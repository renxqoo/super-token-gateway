import type {
  CancelRegistrar,
  FastUpstreamResult,
  UpstreamTimingObserver,
} from "@gateway/contracts";
import {
  buildRequestBuffer,
  EMPTY_BUF,
  notDispatched,
  poolOrigin,
  type ActiveExchange,
  type OutboundReservation,
  type PooledConn,
} from "./bun-http1-codec.ts";
import { createHttp1ExchangeHandlers } from "./bun-http1-exchange.ts";
import { connectionFailure, createBunHttp1PoolState } from "./bun-http1-pool-state.ts";
import { createHttp1ResponseHandler } from "./bun-http1-response.ts";
import { createBunHttp1SocketHandlers } from "./bun-http1-sockets.ts";
import type { DialPermit, createDialScheduler } from "./dial-scheduler.ts";
import { markUpstream } from "./transport-timing.ts";

export { connectionFailure };

export function createBunHttp1Pool(
  maxIdle: number,
  sseFraming: WeakMap<Response, "chunked" | number>,
  bufferedBodies: WeakMap<Response, Uint8Array>,
  dialScheduler: ReturnType<typeof createDialScheduler>,
) {
  const poolState = createBunHttp1PoolState(maxIdle, dialScheduler);
  const {
    isClosed,
    trackConn,
    destroyConn,
    returnToIdle,
    popIdle,
    tryReserveIdle,
    reserve,
    closeAll,
  } = poolState;

  const {
    stopDialWait,
    cleanupExchange,
    finishSuccess,
    failExchange,
    cancelActiveExchange,
    createResponse,
    flushWrite,
  } = createHttp1ExchangeHandlers({ returnToIdle, destroyConn });

  const { handleHeadersComplete, feedBody, closeBodySink } = createHttp1ResponseHandler({
    cancelActiveExchange,
    failExchange,
    finishSuccess,
    createResponse,
    bufferedBodies,
    sseFraming,
  });

  const { dispatchAfterReady, socketHandlers } = createBunHttp1SocketHandlers({
    isClosed,
    destroyConn,
    returnToIdle,
    failExchange,
    finishSuccess,
    flushWrite,
    handleHeadersComplete,
    feedBody,
    closeBodySink,
  });

  function sendExchange<T>(
    hostname: string,
    port: number,
    path: string,
    method: string,
    headers: Record<string, string>,
    body: string | Uint8Array | undefined,
    signal: AbortSignal | undefined,
    dispatchDeadline: number | undefined,
    releaseSlot: () => void,
    fastMode: boolean,
    tls?: { serverName?: string; rejectUnauthorized: true },
    headersValidated = false,
    onCancelRegister?: CancelRegistrar,
    outbound?: OutboundReservation,
    timing?: UpstreamTimingObserver,
  ): Promise<T> {
    const built = buildRequestBuffer(method, path, headers, body, headersValidated);
    const reqBuf = built.payload;
    const reqBytes = built.byteLength;
    const isTls = tls !== undefined;
    const origin = poolOrigin(hostname, port, tls);
    return new Promise<T>((resolve, reject) => {
      const ex: ActiveExchange = {
        method,
        timing,
        signal,
        dispatchDeadline,
        canHaveDispatched: false,
        settledHeader: false,
        finished: false,
        informationalCount: 0,
        headerBuf: null,
        status: 502,
        contentType: "",
        headers: {},
        connectionClose: false,
        isChunked: false,
        contentLength: -1,
        bodyRemaining: -1,
        bufferedChunks: null,
        bufferedTotal: 0,
        streamController: null,
        zlibInput: null,
        chunkBuf: EMPTY_BUF,
        chunkState: { phase: "size" },
        dispatchTimer: undefined,
        abortHandler: undefined,
        cancelDetach: undefined,
        pendingWrite: null,
        pendingWriteBytes: 0,
        fastMode,
        resolve: resolve as (res: Response) => void,
        resolveFast: fastMode ? (resolve as (res: FastUpstreamResult) => void) : undefined,
        reject,
        releaseSlot,
        slotReleased: false,
      };

      const taken = outbound?.take();
      if (outbound && !taken) {
        releaseSlot();
        reject(notDispatched());
        return;
      }
      const reused = taken?.idle && !taken.idle.closed ? taken.idle : popIdle(origin);
      let conn: PooledConn = reused ?? {
        origin,
        isTls,
        verifyHost: isTls ? tls.serverName || hostname : "",
        socket: null,
        connected: false,
        closed: false,
        inUse: true,
        readPaused: false,
        exchange: null,
        writeBuf: null,
        writeBytes: 0,
        writeOffset: 0,
      };
      conn.exchange = ex;
      if (!reused) trackConn(conn);
      if (reused) taken?.dial?.release();
      const dial = taken?.dial;
      if (dial && !reused) {
        const release = ex.releaseSlot;
        ex.releaseSlot = () => {
          dial.release();
          release();
        };
      }

      const triggerAbort = (reason: unknown) => {
        const err = !ex.canHaveDispatched
          ? notDispatched()
          : (reason ?? new Error("Upstream request aborted"));
        failExchange(conn, ex, err);
      };
      if (onCancelRegister) {
        ex.cancelDetach = onCancelRegister(triggerAbort);
        if (ex.finished) return;
      }
      if (signal) {
        const onAbort = () => triggerAbort(signal.reason);
        ex.abortHandler = onAbort;
        signal.addEventListener("abort", onAbort, { once: true });
        if (signal.aborted) {
          onAbort();
          return;
        }
      }

      const expired = dispatchDeadline !== undefined && !(performance.now() < dispatchDeadline);
      if (isClosed() || expired) {
        if (reused) {
          conn.exchange = null;
          cleanupExchange(ex);
          returnToIdle(conn);
          ex.finished = true;
          ex.settledHeader = true;
          reject(notDispatched());
        } else {
          failExchange(conn, ex, notDispatched());
        }
        return;
      }

      if (reused) {
        ex.canHaveDispatched = true;
        markUpstream(timing, "connection_reused");
        markUpstream(timing, "connection_ready");
        conn.writeBuf = reqBuf;
        conn.writeBytes = reqBytes;
        conn.writeOffset = 0;
        flushWrite(conn);
        return;
      }

      ex.pendingWrite = reqBuf;
      ex.pendingWriteBytes = reqBytes;
      if (dispatchDeadline !== undefined) {
        ex.dispatchTimer = setTimeout(
          () => failExchange(conn, ex, notDispatched()),
          Math.max(0, dispatchDeadline - performance.now()),
        );
      }

      const startDial = (permit: DialPermit) => {
        delete ex.dialAbort;
        if (ex.finished) {
          permit.release();
          return;
        }
        const finished = permit.start();
        if (!finished) {
          permit.release();
          failExchange(conn, ex, notDispatched());
          return;
        }
        markUpstream(timing, "dial_start");
        conn.finishDial = () => {
          delete conn.finishDial;
          finished();
        };
        const onError = (error: unknown) => {
          conn.finishDial?.();
          failExchange(conn, ex, ex.canHaveDispatched ? error : connectionFailure(isTls, error));
        };
        try {
          void Bun.connect<PooledConn>({
            hostname,
            port,
            ...(isTls
              ? { tls: { rejectUnauthorized: true, serverName: tls.serverName ?? "" } }
              : {}),
            data: conn,
            socket: socketHandlers,
          }).catch(onError);
        } catch (error) {
          onError(error);
        }
      };
      if (dial) {
        startDial(dial);
        return;
      }
      ex.dialAbort = new AbortController();
      const onWaitFailure = (error: unknown) => failExchange(conn, ex, error);
      const useReservation = (ticket: OutboundReservation) => {
        stopDialWait(ex);
        if (ex.finished) {
          ticket.release();
          return;
        }
        const acquired = ticket.take()!;
        if (acquired.dial) {
          startDial(acquired.dial);
        } else if (acquired.idle && !acquired.idle.closed) {
          conn.exchange = null;
          destroyConn(conn);
          conn = acquired.idle;
          conn.exchange = ex;
          markUpstream(timing, "connection_reused");
          dispatchAfterReady(conn);
        } else {
          waitForConnection();
        }
      };
      function waitForConnection() {
        try {
          if (timing) {
            ex.dialWaiting = true;
            markUpstream(timing, "wait_start");
          }
          const ticket = reserve(
            hostname,
            port,
            tls,
            reqBytes,
            ex.dialAbort?.signal,
            dispatchDeadline,
          );
          if (ticket instanceof Promise) void ticket.then(useReservation, onWaitFailure);
          else useReservation(ticket);
        } catch (error) {
          onWaitFailure(error);
        }
      }
      waitForConnection();
    });
  }

  return {
    reserve,
    tryReserveIdle,
    send(
      hostname: string,
      port: number,
      path: string,
      method: string,
      headers: Record<string, string>,
      body: string | Uint8Array | undefined,
      signal: AbortSignal | undefined,
      dispatchDeadline: number | undefined,
      releaseSlot: () => void,
      tls?: { serverName?: string; rejectUnauthorized: true },
      headersValidated = false,
      onCancelRegister?: CancelRegistrar,
      outbound?: OutboundReservation,
      timing?: UpstreamTimingObserver,
    ): Promise<Response> {
      return sendExchange<Response>(
        hostname,
        port,
        path,
        method,
        headers,
        body,
        signal,
        dispatchDeadline,
        releaseSlot,
        false,
        tls,
        headersValidated,
        onCancelRegister,
        outbound,
        timing,
      );
    },
    sendFast(
      hostname: string,
      port: number,
      path: string,
      method: string,
      headers: Record<string, string>,
      body: string | Uint8Array | undefined,
      signal: AbortSignal | undefined,
      dispatchDeadline: number | undefined,
      releaseSlot: () => void,
      tls?: { serverName?: string; rejectUnauthorized: true },
      headersValidated = false,
      onCancelRegister?: CancelRegistrar,
      outbound?: OutboundReservation,
      timing?: UpstreamTimingObserver,
    ): Promise<FastUpstreamResult> {
      return sendExchange<FastUpstreamResult>(
        hostname,
        port,
        path,
        method,
        headers,
        body,
        signal,
        dispatchDeadline,
        releaseSlot,
        true,
        tls,
        headersValidated,
        onCancelRegister,
        outbound,
        timing,
      );
    },
    close() {
      closeAll(failExchange);
    },
  };
}
