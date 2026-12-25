import { UpstreamPreDispatchError } from "@gateway/contracts";
import {
  notDispatched,
  poolOrigin,
  type ActiveExchange,
  type OutboundReservation,
  type PooledConn,
} from "./bun-http1-codec.ts";
import { dialTargetKey, type DialPermit, type createDialScheduler } from "./dial-scheduler.ts";

const IDLE_TTL_MS = 20_000;
const IDLE_SWEEP_MS = 5_000;
const LOCAL_ERRNOS = new Set(["EADDRNOTAVAIL", "EMFILE", "ENFILE"]);

export function connectionFailure(tls: boolean, cause?: unknown): UpstreamPreDispatchError {
  const code = (cause as NodeJS.ErrnoException | undefined)?.code ?? "";
  return LOCAL_ERRNOS.has(code)
    ? new UpstreamPreDispatchError(
        "upstream_capacity",
        "Local upstream socket capacity exceeded",
        cause,
      )
    : new UpstreamPreDispatchError(
        tls ? "upstream_tls" : "upstream_connect",
        "Upstream connection failed before dispatch",
        cause,
      );
}

export function terminateSocket(sock: Bun.Socket<PooledConn>): void {
  try {
    sock.terminate();
  } catch {
    try {
      sock.end();
    } catch {
      void 0;
    }
  }
}

export function createBunHttp1PoolState(
  maxIdle: number,
  dialScheduler: ReturnType<typeof createDialScheduler>,
) {
  const idleByOrigin = new Map<string, PooledConn[]>();
  const idleOrder = new Map<PooledConn, number>();
  const reuseWaiters = new Map<string, Set<(connection: PooledConn) => boolean>>();
  const allConns = new Set<PooledConn>();
  let sweepTimer: ReturnType<typeof setInterval> | undefined;
  let closed = false;

  const removeIdle = (conn: PooledConn) => {
    if (!idleOrder.delete(conn)) return;
    const list = idleByOrigin.get(conn.origin);
    if (list) {
      const idx = list.indexOf(conn);
      if (idx !== -1) list.splice(idx, 1);
      if (list.length === 0) idleByOrigin.delete(conn.origin);
    }
  };

  const destroyConn = (conn: PooledConn) => {
    conn.finishDial?.();
    removeIdle(conn);
    allConns.delete(conn);
    conn.closed = true;
    conn.inUse = false;
    conn.readPaused = false;
    conn.writeBuf = null;
    conn.writeBytes = 0;
    conn.writeOffset = 0;
    const sock = conn.socket;
    conn.socket = null;
    if (sock) terminateSocket(sock);
  };

  const ensureSweep = () => {
    if (sweepTimer) return;
    sweepTimer = setInterval(() => {
      if (idleOrder.size === 0) return;
      const cutoff = performance.now() - IDLE_TTL_MS;
      for (const [conn, since] of idleOrder) {
        if (since > cutoff) break;
        removeIdle(conn);
        destroyConn(conn);
      }
    }, IDLE_SWEEP_MS);
    sweepTimer.unref();
  };

  const returnToIdle = (conn: PooledConn) => {
    if (closed || conn.closed || !conn.socket || maxIdle === 0) {
      destroyConn(conn);
      return;
    }
    if (conn.readPaused) {
      conn.readPaused = false;
      const pausable = conn.socket as Bun.Socket<PooledConn> & { resume?: () => void };
      if (typeof pausable.resume === "function") {
        try {
          pausable.resume();
        } catch {
          destroyConn(conn);
          return;
        }
      }
    }
    const waiting = reuseWaiters.get(conn.origin);
    if (waiting) {
      for (const offer of waiting) {
        if (offer(conn)) return;
      }
    }
    conn.inUse = false;
    conn.exchange = null;
    let list = idleByOrigin.get(conn.origin);
    if (!list) {
      list = [];
      idleByOrigin.set(conn.origin, list);
    }
    list.push(conn);
    idleOrder.delete(conn);
    idleOrder.set(conn, performance.now());
    ensureSweep();
    while (idleOrder.size > maxIdle) {
      const oldest = idleOrder.keys().next().value;
      if (!oldest) break;
      removeIdle(oldest);
      destroyConn(oldest);
    }
  };

  const popIdle = (origin: string): PooledConn | null => {
    const list = idleByOrigin.get(origin);
    if (!list) return null;
    const cutoff = performance.now() - IDLE_TTL_MS;
    while (list.length > 0) {
      const conn = list.pop()!;
      const since = idleOrder.get(conn);
      idleOrder.delete(conn);
      if (!conn.closed && conn.socket) {
        if (since !== undefined && since <= cutoff) {
          destroyConn(conn);
          continue;
        }
        if (list.length === 0) idleByOrigin.delete(origin);
        conn.inUse = true;
        return conn;
      }
    }
    idleByOrigin.delete(origin);
    return null;
  };

  function reservation(idle: PooledConn | null, dial: DialPermit | null): OutboundReservation {
    let available = true;
    return {
      take() {
        if (!available) return undefined;
        available = false;
        return { idle, dial };
      },
      release() {
        if (!available) return;
        available = false;
        if (idle) returnToIdle(idle);
        dial?.release();
      },
    };
  }

  function tryReserveIdle(
    host: string,
    port: number,
    tls: { serverName?: string } | undefined,
  ): OutboundReservation | null {
    if (closed) return null;
    const idle = popIdle(poolOrigin(host, port, tls));
    return idle ? reservation(idle, null) : null;
  }

  function reserve(
    host: string,
    port: number,
    tls: { serverName?: string } | undefined,
    bytes: number,
    signal?: AbortSignal | null,
    deadline?: number,
  ): OutboundReservation | Promise<OutboundReservation> {
    if (closed || signal?.aborted || (deadline !== undefined && performance.now() >= deadline)) {
      throw notDispatched();
    }
    const origin = poolOrigin(host, port, tls);
    const idle = popIdle(origin);
    if (idle) return reservation(idle, null);
    const dialReq = dialScheduler.acquireCancellable(
      dialTargetKey(host, port),
      bytes,
      signal,
      deadline,
    );
    if ("permit" in dialReq) return reservation(null, dialReq.permit);
    return new Promise((resolve, reject) => {
      let queue = reuseWaiters.get(origin);
      if (!queue) {
        queue = new Set();
        reuseWaiters.set(origin, queue);
      }
      const waiting = queue;
      const remove = () => {
        if (!waiting.delete(offer)) return false;
        if (!waiting.size) reuseWaiters.delete(origin);
        return true;
      };
      const offer = (connection: PooledConn) => {
        if (signal?.aborted || (deadline !== undefined && performance.now() >= deadline)) {
          remove();
          dialReq.cancel();
          reject(notDispatched());
          return false;
        }
        if (!remove()) return false;
        connection.inUse = true;
        dialReq.cancel();
        resolve(reservation(connection, null));
        return true;
      };
      waiting.add(offer);
      void dialReq.promise.then(
        (permit) => {
          if (remove()) resolve(reservation(null, permit));
          else permit.release();
        },
        (error) => {
          if (remove()) reject(error);
        },
      );
    });
  }

  function closeAll(
    failExchange: (conn: PooledConn, ex: ActiveExchange, err: unknown) => void,
  ): void {
    if (closed) return;
    closed = true;
    if (sweepTimer) {
      clearInterval(sweepTimer);
      sweepTimer = undefined;
    }
    for (const conn of allConns) {
      conn.finishDial?.();
      const ex = conn.exchange;
      if (ex && !ex.finished) {
        failExchange(
          conn,
          ex,
          ex.canHaveDispatched ? new Error("Upstream transport closed") : notDispatched(),
        );
      } else {
        destroyConn(conn);
      }
    }
    idleByOrigin.clear();
    idleOrder.clear();
    allConns.clear();
    reuseWaiters.clear();
  }

  return {
    isClosed: () => closed,
    trackConn: (conn: PooledConn) => {
      allConns.add(conn);
    },
    destroyConn,
    returnToIdle,
    popIdle,
    tryReserveIdle,
    reserve,
    closeAll,
  };
}
