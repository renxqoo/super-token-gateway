import { createServer, request as httpRequest } from 'node:http';
import { createServer as createHttpsServer } from 'node:https';
import type { IncomingMessage, OutgoingHttpHeaders, ServerResponse } from 'node:http';
import type { ServerOptions } from 'node:https';
import type { Duplex } from 'node:stream';
import { Buffer } from 'node:buffer';

interface DevProxyOptions {
  origin: URL;
  nextPort: number;
  nextHostname?: string;
  clientIpHeader: string;
  tls?: ServerOptions;
}

function proxyHeaders(request: IncomingMessage, options: DevProxyOptions): OutgoingHttpHeaders {
  const address = request.socket.remoteAddress;
  const headers: OutgoingHttpHeaders = { ...request.headers };
  delete headers.forwarded;
  delete headers['x-oneaster-login-proxy-token'];
  headers.host = options.origin.host;
  headers['x-forwarded-host'] = options.origin.host;
  headers['x-forwarded-proto'] = options.origin.protocol.slice(0, -1);
  headers['x-forwarded-port'] =
    options.origin.port || (options.origin.protocol === 'https:' ? '443' : '80');
  headers['x-forwarded-for'] = address;
  headers['x-real-ip'] = address;
  headers[options.clientIpHeader.toLowerCase()] = address;
  return headers;
}

function proxyRequest(
  request: IncomingMessage,
  response: ServerResponse,
  options: DevProxyOptions,
) {
  const headers = proxyHeaders(request, options);
  const upstream = httpRequest(
    {
      hostname: options.nextHostname ?? '127.0.0.1',
      port: options.nextPort,
      path: redactDevGitHubCallback(request.url, headers),
      method: request.method,
      headers,
    },
    (incoming) => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.on('error', () => response.destroy());
      incoming.pipe(response);
    },
  );
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.on('error', () => upstream.destroy());
  response.on('close', () => upstream.destroy());
  request.pipe(upstream);
}

export function redactDevGitHubCallback(url: string | undefined, headers: OutgoingHttpHeaders) {
  delete headers['x-oneaster-dev-github-callback'];
  const callback = /^\/oauth\/github\/?(?:\?(.*))?$/.exec(url ?? '');
  if (!callback) return url;
  if (callback[1] && callback[1].length <= 5500)
    headers['x-oneaster-dev-github-callback'] = Buffer.from(callback[1]).toString('base64url');
  return '/oauth/github';
}

function proxyUpgrade(
  { request, socket, head }: { request: IncomingMessage; socket: Duplex; head: Buffer },
  options: DevProxyOptions,
) {
  if (
    !/^\/_next\/hmr(?:\?|$)/.test(request.url ?? '') ||
    request.headers.origin !== options.origin.origin
  ) {
    socket.destroy();
    return;
  }
  const upstream = httpRequest({
    hostname: options.nextHostname ?? '127.0.0.1',
    port: options.nextPort,
    path: request.url,
    method: request.method,
    headers: proxyHeaders(request, options),
  });
  upstream.setTimeout(10_000, () => upstream.destroy());
  upstream.once('error', () => socket.destroy());
  upstream.once('response', (response) => {
    response.destroy();
    socket.destroy();
  });
  socket.once('error', () => upstream.destroy());
  socket.once('close', () => upstream.destroy());
  upstream.once('upgrade', (response, connection, data) => {
    if (socket.destroyed) {
      connection.destroy();
      return;
    }
    connection.setTimeout(0);
    connection.once('error', () => socket.destroy());
    connection.once('close', () => socket.destroy());
    socket.once('close', () => connection.destroy());
    const lines = ['HTTP/1.1 101 Switching Protocols'];
    for (let index = 0; index < response.rawHeaders.length; index += 2)
      lines.push(`${response.rawHeaders[index]}: ${response.rawHeaders[index + 1]}`);
    socket.write(`${lines.join('\r\n')}\r\n\r\n`);
    if (data.length > 0) socket.write(data);
    if (head.length > 0) connection.write(head);
    connection.pipe(socket).pipe(connection);
  });
  upstream.end();
}

export async function startDevProxy(options: DevProxyOptions) {
  const handle = (request: IncomingMessage, response: ServerResponse) => {
    if (request.headers.host !== options.origin.host) {
      response.writeHead(421).end();
      return;
    }
    proxyRequest(request, response, options);
  };
  const server =
    options.origin.protocol === 'https:'
      ? createHttpsServer(options.tls ?? {}, handle)
      : createServer(handle);
  const sockets = new Set<Duplex>();
  server.on('connection', (socket) => {
    sockets.add(socket);
    socket.once('close', () => sockets.delete(socket));
  });
  server.on('upgrade', (request, socket, head) => {
    if (request.headers.host !== options.origin.host) socket.destroy();
    else proxyUpgrade({ request, socket, head }, options);
  });
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(
      Number(options.origin.port || (options.origin.protocol === 'https:' ? 443 : 80)),
      options.origin.hostname === 'localhost'
        ? '127.0.0.1'
        : options.origin.hostname.replace(/^\[|\]$/g, ''),
      resolve,
    );
  });
  return {
    close: () =>
      new Promise<void>((resolve, reject) => {
        for (const socket of sockets) socket.destroy();
        server.close((error) => (error ? reject(error) : resolve()));
      }),
  };
}
