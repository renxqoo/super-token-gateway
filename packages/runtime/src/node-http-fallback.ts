import { Agent, request as httpRequest, type ClientRequest } from "node:http";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Readable, type Duplex } from "node:stream";
import type { TLSSocket } from "node:tls";
import {
  GatewayError,
  UpstreamPreDispatchError,
  type CancelRegistrar,
  type UpstreamTimingObserver,
} from "@gateway/contracts";
import { notDispatched } from "./bun-http1-codec.ts";
import { connectionFailure } from "./bun-http1-pool-state.ts";
import { dialTargetKey, type DialPermit, type createDialScheduler } from "./dial-scheduler.ts";
import { handleNodeIncomingResponse } from "./http-response-decode.ts";
import { markUpstream } from "./transport-timing.ts";

const IDLE_TTL_MS = 30_000;
const IDLE_SWEEP_MS = 5_000;

type NodeDial = {
  target: string;
  bytes: number;
  signal: AbortSignal;
  deadline: number | undefined;
  timing: UpstreamTimingObserver | undefined;
};

type NodeStreamInit = {
  signal?: AbortSignal | null | undefined;
  dispatchDeadline?: number | undefined;
  onCancelRegister?: CancelRegistrar | undefined;
  onTiming?: UpstreamTimingObserver | undefined;
};

export type NodeStreamRequestParams = {
  url: URL;
  parts: { hostname: string; port: number; path: string; secure: boolean };
  method: string;
  headers: Record<string, string>;
  bytes: string | Uint8Array | undefined;
  streamBody: ReadableStream<Uint8Array> | null;
  serverName: string | undefined;
  init: NodeStreamInit;
  release: () => void;
  onRequestStarted: () => void;
};

function limitNodeDials(
  agent: Agent,
  isTls: boolean,
  dialScheduler: ReturnType<typeof createDialScheduler>,
): void {
  const connect = agent.createConnection.bind(agent);
  agent.createConnection = (options, complete) => {
    const context = (options as typeof options & { upstreamDial?: NodeDial }).upstreamDial;
    if (!context || !complete) return connect(options, complete);
    const reject = complete as (error: Error) => void;
    const start = (permit: DialPermit): Duplex => {
      if (context.signal.aborted) {
        permit.release();
        throw notDispatched();
      }
      const finish = permit.start();
      if (!finish) {
        permit.release();
        throw notDispatched();
      }
      markUpstream(context.timing, "dial_start");
      try {
        const socket = connect(options);
        if (!socket) throw connectionFailure(isTls);
        socket.once(isTls ? "secureConnect" : "connect", finish);
        if (context.timing) socket.once("connect", () => markUpstream(context.timing, "tcp_ready"));
        socket.once("close", finish);
        return socket;
      } catch (error) {
        finish();
        throw error;
      }
    };
    const asError = (error: unknown) =>
      error instanceof Error ? error : connectionFailure(isTls, error);
    try {
      const permit = dialScheduler.acquire(
        context.target,
        context.bytes,
        context.signal,
        context.deadline,
      );
      if (!(permit instanceof Promise)) return start(permit);
      markUpstream(context.timing, "wait_start");
      void permit.then(
        (ticket) => {
          markUpstream(context.timing, "wait_end");
          try {
            complete(null, start(ticket));
          } catch (error) {
            reject(asError(error));
          }
        },
        (error) => {
          markUpstream(context.timing, "wait_end");
          reject(asError(error));
        },
      );
    } catch (error) {
      reject(asError(error));
    }
    return undefined;
  };
}

export function createNodeHttpFallback({
  maxConnections,
  maxIdle,
  dialScheduler,
  sseFraming,
  bufferedBodies,
}: {
  maxConnections: number;
  maxIdle: number;
  dialScheduler: ReturnType<typeof createDialScheduler>;
  sseFraming: WeakMap<Response, "chunked" | number>;
  bufferedBodies: WeakMap<Response, Uint8Array>;
}) {
  const options = {
    keepAlive: true,
    maxSockets: maxConnections,
    maxTotalSockets: maxConnections + maxIdle,
    maxFreeSockets: maxIdle,
    proxyEnv: {},
  };
  const plain = new Agent(options);
  const secure = new HttpsAgent({ ...options, rejectUnauthorized: true });
  const idle = new Map<Duplex, number>();
  const watched = new WeakSet<Duplex>();
  const active = new Set<ClientRequest>();
  let idleSweepTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const ensureSweep = () => {
    if (idleSweepTimer) return;
    idleSweepTimer = setInterval(() => {
      if (idle.size === 0) return;
      const cutoff = performance.now() - IDLE_TTL_MS;
      for (const [socket, since] of idle) {
        if (since > cutoff) break;
        idle.delete(socket);
        socket.destroy();
      }
    }, IDLE_SWEEP_MS);
    idleSweepTimer.unref();
  };

  limitNodeDials(plain, false, dialScheduler);
  limitNodeDials(secure, true, dialScheduler);

  for (const agent of [plain, secure]) {
    const keep = agent.keepSocketAlive.bind(agent) as (socket: Duplex) => boolean;
    const reuse = agent.reuseSocket.bind(agent);
    agent.keepSocketAlive = (socket) => {
      if (closed || maxIdle === 0 || !keep(socket)) return false;
      idle.delete(socket);
      idle.set(socket, performance.now());
      ensureSweep();
      if (!watched.has(socket)) {
        watched.add(socket);
        socket.once("close", () => idle.delete(socket));
      }
      while (idle.size > maxIdle) {
        const oldest = idle.keys().next().value;
        if (!oldest) break;
        idle.delete(oldest);
        oldest.destroy();
      }
      return true;
    };
    agent.reuseSocket = (socket, request) => {
      idle.delete(socket);
      reuse(socket, request);
    };
  }

  function sendStream(params: NodeStreamRequestParams): Promise<Response> {
    const { url, parts, method, headers, bytes, streamBody, serverName, init, release } = params;
    const { hostname, port, path, secure: secureRequest } = parts;
    const { signal, dispatchDeadline, onCancelRegister, onTiming } = init;

    return new Promise<Response>((resolve, reject) => {
      const dialAbort = new AbortController();
      let canHaveDispatched = false;
      let assigned: ClientRequest["socket"] | undefined;
      const readyEvent = secureRequest ? "secureConnect" : "connect";
      let dispatchTimer: ReturnType<typeof setTimeout> | undefined;
      let detachCancel: (() => void) | undefined;

      const sendBody = () => {
        if (bytes !== undefined) request.end(bytes);
        else if (streamBody) {
          const body = Readable.fromWeb(
            streamBody as unknown as Parameters<typeof Readable.fromWeb>[0],
          );
          body.once("error", (error) => request.destroy(error));
          request.once("error", () => body.destroy());
          body.pipe(request);
        } else request.end();
      };

      const markConnected = () => {
        if (canHaveDispatched) return;
        if (dispatchTimer) {
          clearTimeout(dispatchTimer);
          dispatchTimer = undefined;
        }
        if (
          dispatchDeadline !== undefined &&
          (performance.now() >= dispatchDeadline || signal?.aborted)
        ) {
          request.destroy(notDispatched());
          return;
        }
        canHaveDispatched = true;
        if (request.reusedSocket) markUpstream(onTiming, "connection_reused");
        else if (secureRequest) markUpstream(onTiming, "tls_ready");
        markUpstream(onTiming, "connection_ready");
        if (dispatchDeadline !== undefined) sendBody();
      };

      const reqOptions = {
        protocol: url.protocol,
        hostname,
        port,
        path,
        method,
        headers,
        agent: secureRequest ? secure : plain,
        upstreamDial: {
          target: dialTargetKey(hostname, port),
          bytes: Math.max(0, Number(headers["content-length"] ?? 0) || 0),
          signal: dialAbort.signal,
          deadline: dispatchDeadline,
          timing: onTiming,
        } satisfies NodeDial,
        ...(secureRequest ? { rejectUnauthorized: true as const } : {}),
        ...(secureRequest && serverName ? { servername: serverName } : {}),
      };

      const request = (secureRequest ? httpsRequest : httpRequest)(reqOptions, (response) => {
        markUpstream(onTiming, "response_headers");
        markConnected();
        response.once("end", detachAbort);
        handleNodeIncomingResponse({
          request,
          response,
          method,
          bufferedBodies,
          sseFraming,
          resolve,
          reject,
        });
      });

      const watchSocket = (socket: NonNullable<ClientRequest["socket"]>) => {
        assigned = socket;
        if (
          request.reusedSocket ||
          (secureRequest ? (socket as TLSSocket).authorized : !socket.connecting)
        ) {
          markConnected();
        } else {
          socket.once(readyEvent, markConnected);
          if (dispatchDeadline !== undefined && !dispatchTimer) {
            dispatchTimer = setTimeout(
              () => request.destroy(notDispatched()),
              Math.max(0, dispatchDeadline - performance.now()),
            );
          }
        }
      };

      const preDispatch = () =>
        !canHaveDispatched &&
        (dispatchDeadline !== undefined ||
          (!request.reusedSocket &&
            !(secureRequest && (request.socket as TLSSocket | undefined)?.authorized)));

      const abort = (reason?: unknown) => {
        dialAbort.abort();
        const error = preDispatch()
          ? notDispatched()
          : (reason ?? signal?.reason ?? new Error("Upstream request aborted"));
        if (error instanceof UpstreamPreDispatchError) reject(error);
        request.destroy(error instanceof Error ? error : new Error("Upstream request aborted"));
      };
      const detachAbort = () => {
        signal?.removeEventListener("abort", abort);
        detachCancel?.();
        detachCancel = undefined;
      };

      active.add(request);
      request.once("close", () => {
        dialAbort.abort();
        if (dispatchTimer) {
          clearTimeout(dispatchTimer);
          dispatchTimer = undefined;
        }
        active.delete(request);
        detachAbort();
        assigned?.removeListener(readyEvent, markConnected);
        release();
      });
      params.onRequestStarted();
      request.once("socket", watchSocket);
      if (onTiming) request.once("finish", () => markUpstream(onTiming, "request_written"));
      request.once("error", (error) => {
        reject(
          preDispatch() && !(error instanceof UpstreamPreDispatchError)
            ? connectionFailure(secureRequest, error)
            : error,
        );
      });
      signal?.addEventListener("abort", abort, { once: true });
      if (onCancelRegister) detachCancel = onCancelRegister((r) => abort(r));
      if (signal?.aborted) abort();
      request.once("upgrade", (_response, socket) => {
        socket.destroy();
        reject(
          new GatewayError(502, "unsupported_upstream_upgrade", "Upstream upgrade is unsupported"),
        );
      });
      if (dispatchDeadline === undefined) sendBody();
    });
  }

  return {
    sendStream,
    close() {
      if (closed) return;
      closed = true;
      if (idleSweepTimer) {
        clearInterval(idleSweepTimer);
        idleSweepTimer = undefined;
      }
      idle.clear();
      for (const request of active) request.destroy(new Error("Upstream transport closed"));
      active.clear();
      plain.destroy();
      secure.destroy();
    },
  };
}
