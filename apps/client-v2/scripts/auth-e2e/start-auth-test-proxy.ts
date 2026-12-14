import { createServer } from 'node:https';
import { request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse, OutgoingHttpHeaders } from 'node:http';
import type { ServerOptions } from 'node:https';
import type { Duplex } from 'node:stream';
import type { Buffer } from 'node:buffer';
import type { AuthTestState } from './auth-test-types';
import { handleAuthTestControl } from './handle-auth-test-control';
import { handleMediaTestControl } from '../media-studio-e2e/handle-media-test-control';
import { handleStripeTestControl } from '../billing-e2e/handle-stripe-test-control';
import { disposeStripeFixtures } from '../billing-e2e/stripe-fixture-state';
import {
  handleContentTestControl,
  type ContentTestState,
} from '../content-e2e/start-content-test-upstream';
import { closeAuthTestServer, listenAuthTestServer } from './listen-auth-test-server';
import { redactDevGitHubCallback } from '../start-dev-proxy';

interface ProxyOptions {
  port: number;
  nextPort: number;
  tls: ServerOptions;
  state: AuthTestState;
  contentState?: ContentTestState;
}

function getProxyHeaders(request: IncomingMessage, options: ProxyOptions) {
  const host = `127.0.0.1:${options.port}`;
  const headers: OutgoingHttpHeaders = {
    ...request.headers,
    host,
    'x-forwarded-host': host,
    'x-forwarded-proto': 'https',
    'x-forwarded-for': '127.0.0.1',
    'x-oneaster-client-ip': request.socket.remoteAddress ?? '127.0.0.1',
  };
  delete headers.forwarded;
  delete headers['x-oneaster-login-proxy-token'];
  return headers;
}

function proxyToNext(request: IncomingMessage, response: ServerResponse, options: ProxyOptions) {
  const headers = getProxyHeaders(request, options);
  const upstream = httpRequest(
    {
      host: '127.0.0.1',
      port: options.nextPort,
      path:
        process.env.ONEASTER_E2E_MODE === 'development'
          ? redactDevGitHubCallback(request.url, headers)
          : request.url,
      method: request.method,
      headers,
    },
    (incoming) => {
      response.writeHead(incoming.statusCode ?? 502, incoming.headers);
      incoming.pipe(response);
    },
  );
  upstream.on('error', () => {
    if (!response.headersSent) response.writeHead(502);
    response.end();
  });
  request.on('aborted', () => upstream.destroy());
  request.pipe(upstream);
}

function proxyUpgrade(
  { request, socket, head }: { request: IncomingMessage; socket: Duplex; head: Buffer },
  options: ProxyOptions,
) {
  if (!/^\/_next\/hmr(?:\?|$)/.test(request.url ?? '')) {
    socket.destroy();
    return;
  }
  const upstream = httpRequest({
    host: '127.0.0.1',
    port: options.nextPort,
    path: request.url,
    method: request.method,
    headers: getProxyHeaders(request, options),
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
    const headers = ['HTTP/1.1 101 Switching Protocols'];
    for (let i = 0; i < response.rawHeaders.length; i += 2)
      headers.push(`${response.rawHeaders[i]}: ${response.rawHeaders[i + 1]}`);
    socket.write(`${headers.join('\r\n')}\r\n\r\n`);
    if (data.length > 0) socket.write(data);
    if (head.length > 0) connection.write(head);
    connection.pipe(socket).pipe(connection);
  });
  upstream.end();
}

export async function startAuthTestProxy(options: ProxyOptions) {
  const upgrades = new Set<Duplex>();
  const server = createServer(options.tls, (request, response) => {
    if (request.url === '/__stripe-control' && request.method === 'POST') {
      void handleStripeTestControl(request, response, options.state).catch(() => {
        response.writeHead(500).end();
      });
      return;
    }
    if (request.url === '/__media-control' && request.method === 'POST') {
      void handleMediaTestControl(request, response, options.state).catch(() => {
        response.writeHead(500).end();
      });
      return;
    }
    if (request.url === '/__content-control' && request.method === 'POST' && options.contentState) {
      void handleContentTestControl(request, response, options.contentState).catch(() => {
        response.writeHead(500).end();
      });
      return;
    }
    if (request.url === '/__auth-control' && request.method === 'POST') {
      void handleAuthTestControl(request, response, options.state).catch(() => {
        response.writeHead(500).end();
      });
      return;
    }
    proxyToNext(request, response, options);
  });
  server.on('upgrade', (request, socket, head) => {
    upgrades.add(socket);
    socket.once('close', () => upgrades.delete(socket));
    proxyUpgrade({ request, socket, head }, options);
  });
  return {
    ...(await listenAuthTestServer(server, options.port)),
    close: async () => {
      disposeStripeFixtures(options.state.accounts.values());
      for (const socket of upgrades) socket.destroy();
      await closeAuthTestServer(server);
    },
  };
}
