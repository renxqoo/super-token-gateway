import { checkServerIdentity } from "node:tls";
import { GatewayError, UpstreamPreDispatchError } from "@gateway/contracts";
import {
  HEADER_END,
  MAX_HEADER_BYTES,
  notDispatched,
  type ActiveExchange,
  type PooledConn,
} from "./bun-http1-codec.ts";
import { connectionFailure, terminateSocket } from "./bun-http1-pool-state.ts";
import { markUpstream } from "./transport-timing.ts";

export function createBunHttp1SocketHandlers({
  isClosed,
  destroyConn,
  returnToIdle,
  failExchange,
  finishSuccess,
  flushWrite,
  handleHeadersComplete,
  feedBody,
  closeBodySink,
}: {
  isClosed: () => boolean;
  destroyConn: (conn: PooledConn) => void;
  returnToIdle: (conn: PooledConn) => void;
  failExchange: (conn: PooledConn, ex: ActiveExchange, err: unknown) => void;
  finishSuccess: (conn: PooledConn, ex: ActiveExchange, reuse: boolean) => void;
  flushWrite: (conn: PooledConn) => void;
  handleHeadersComplete: (conn: PooledConn, ex: ActiveExchange, buf: Buffer, sep: number) => void;
  feedBody: (conn: PooledConn, ex: ActiveExchange, chunk: Buffer) => void;
  closeBodySink: (ex: ActiveExchange) => void;
}) {
  const dispatchAfterReady = (conn: PooledConn) => {
    const ex = conn.exchange;
    if (!ex || ex.finished) {
      returnToIdle(conn);
      return;
    }
    if (ex.dispatchTimer) {
      clearTimeout(ex.dispatchTimer);
      ex.dispatchTimer = undefined;
    }
    const expired = ex.dispatchDeadline !== undefined && !(performance.now() < ex.dispatchDeadline);
    if (ex.signal?.aborted || expired) {
      failExchange(conn, ex, notDispatched());
      return;
    }
    ex.canHaveDispatched = true;
    markUpstream(ex.timing, "connection_ready");
    const reqBuf = ex.pendingWrite;
    const reqBytes = ex.pendingWriteBytes;
    ex.pendingWrite = null;
    ex.pendingWriteBytes = 0;
    if (reqBuf) {
      conn.writeBuf = reqBuf;
      conn.writeBytes = reqBytes;
      conn.writeOffset = 0;
      flushWrite(conn);
    }
  };

  const socketHandlers: Bun.SocketHandler<PooledConn> = {
    open(socket) {
      const conn = socket.data;
      if (isClosed() || conn.closed) {
        conn.finishDial?.();
        terminateSocket(socket);
        return;
      }
      if (!conn.isTls) conn.finishDial?.();
      conn.socket = socket;
      markUpstream(conn.exchange?.timing, "tcp_ready");
      if (conn.isTls) return;
      conn.connected = true;
      dispatchAfterReady(conn);
    },
    handshake(socket, authorized, authorizationError) {
      const conn = socket.data;
      conn.finishDial?.();
      if (isClosed() || conn.closed) {
        terminateSocket(socket);
        return;
      }
      conn.socket = socket;
      let tlsErr: unknown = authorized
        ? null
        : (authorizationError ?? new Error("Upstream TLS authorization failed"));
      if (!tlsErr && conn.verifyHost) {
        const peerCert = socket.getPeerCertificate?.();
        if (!peerCert) {
          tlsErr = new Error("Upstream peer certificate is missing");
        } else {
          const idErr = checkServerIdentity(
            conn.verifyHost,
            peerCert as Parameters<typeof checkServerIdentity>[1],
          );
          if (idErr) tlsErr = idErr;
        }
      }
      if (tlsErr) {
        const ex = conn.exchange;
        if (ex && !ex.finished) {
          failExchange(
            conn,
            ex,
            new UpstreamPreDispatchError("upstream_tls", "Upstream TLS handshake failed", tlsErr),
          );
        } else {
          destroyConn(conn);
        }
        return;
      }
      markUpstream(conn.exchange?.timing, "tls_ready");
      conn.connected = true;
      dispatchAfterReady(conn);
    },
    data(socket, chunk) {
      const conn = socket.data;
      const ex = conn.exchange;
      if (!ex || ex.finished) {
        destroyConn(conn);
        return;
      }
      if (!ex.settledHeader && ex.bufferedChunks === null) {
        const buf = ex.headerBuf ? Buffer.concat([ex.headerBuf, chunk]) : chunk;
        const sep = buf.indexOf(HEADER_END);
        if (sep === -1) {
          if (buf.byteLength > MAX_HEADER_BYTES) {
            failExchange(
              conn,
              ex,
              new GatewayError(502, "invalid_upstream", "Upstream response headers too large"),
            );
            return;
          }
          ex.headerBuf = ex.headerBuf ? buf : Buffer.from(buf);
          return;
        }
        ex.headerBuf = null;
        handleHeadersComplete(conn, ex, buf, sep);
        return;
      }
      feedBody(conn, ex, chunk);
    },
    drain(socket) {
      flushWrite(socket.data);
    },
    end(socket) {
      const conn = socket.data;
      const ex = conn.exchange;
      if (!ex || ex.finished) {
        destroyConn(conn);
        return;
      }
      if (ex.settledHeader && !ex.isChunked && ex.contentLength < 0) {
        closeBodySink(ex);
        finishSuccess(conn, ex, false);
        return;
      }
      if (ex.settledHeader && ex.contentLength >= 0 && ex.bodyRemaining === 0) {
        closeBodySink(ex);
        finishSuccess(conn, ex, false);
        return;
      }
      const error = ex.canHaveDispatched
        ? new Error("Upstream closed connection prematurely")
        : connectionFailure(conn.isTls);
      failExchange(conn, ex, error);
    },
    close(socket) {
      const conn = socket.data;
      conn.finishDial?.();
      const ex = conn.exchange;
      if (!ex || ex.finished) {
        destroyConn(conn);
        return;
      }
      if (ex.settledHeader && !ex.isChunked && ex.contentLength < 0) {
        closeBodySink(ex);
        finishSuccess(conn, ex, false);
        return;
      }
      const err = !ex.canHaveDispatched
        ? connectionFailure(conn.isTls)
        : new Error("Upstream connection closed");
      failExchange(conn, ex, err);
    },
    error(socket, error) {
      const conn = socket.data;
      const ex = conn.exchange;
      if (!ex || ex.finished) {
        destroyConn(conn);
        return;
      }
      const wrapped = !ex.canHaveDispatched ? connectionFailure(conn.isTls, error) : error;
      failExchange(conn, ex, wrapped);
    },
    connectError(socket, error) {
      const conn = socket.data;
      conn.finishDial?.();
      const ex = conn.exchange;
      if (!ex || ex.finished) {
        destroyConn(conn);
        return;
      }
      failExchange(conn, ex, ex.canHaveDispatched ? error : connectionFailure(conn.isTls, error));
    },
  };

  return { dispatchAfterReady, socketHandlers };
}
