export type PublicRequestSocket = {
  server: Pick<Bun.Server<undefined>, "timeout">;
  idleTimeoutSeconds: number;
};

const requestSockets = new WeakMap<Request, PublicRequestSocket>();

export function registerPublicRequestSocket(request: Request, socket: PublicRequestSocket): void {
  requestSockets.set(request, socket);
}

export function suspendPublicRequestIdleTimeout(request: Request): (() => void) | undefined {
  const socket = requestSockets.get(request);
  if (!socket) return;
  requestSockets.delete(request);
  socket.server.timeout(request, 0);
  return () => {
    if (!request.signal.aborted) socket.server.timeout(request, socket.idleTimeoutSeconds);
  };
}
