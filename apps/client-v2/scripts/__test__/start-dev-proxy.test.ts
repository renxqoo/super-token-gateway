import { ClientRequest, createServer, request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import type { IncomingHttpHeaders } from 'node:http';
import type { Duplex } from 'node:stream';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { assertPortAvailable } from '../assert-port-available';
import { startDevProxy } from '../start-dev-proxy';

let upstream: ReturnType<typeof createServer>;
let nextPort: number;
let origin: URL;
let proxy: Awaited<ReturnType<typeof startDevProxy>> | undefined;
let requests = 0;
const connections = new Set<Duplex>();

beforeEach(async () => {
  requests = 0;
  upstream = createServer((request, response) => {
    requests += 1;
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => {
      response.writeHead(200, { 'Content-Type': 'application/json' });
      response.end(
        JSON.stringify({
          headers: request.headers,
          body: Buffer.concat(chunks).toString(),
          method: request.method,
          url: request.url,
        }),
      );
    });
  });
  upstream.on('connection', (socket) => {
    connections.add(socket);
    socket.once('close', () => connections.delete(socket));
  });
  upstream.listen(0, '127.0.0.1');
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing upstream address');
  nextPort = address.port;
  origin = new URL(`http://127.0.0.1:${await assertPortAvailable(0)}`);
});

test('GitHub callback credentials reach Next outside its traced URL', async () => {
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
  const headers = { 'x-oneaster-dev-github-callback': 'injected' };
  const callbackQuery = 'code=probe-code&state=probe-state';
  const callback = await sendRequest(headers, undefined, `/oauth/github?${callbackQuery}`);
  const expected = Buffer.from(callbackQuery).toString('base64url');
  expect(JSON.parse(callback.body)).toMatchObject({
    url: '/oauth/github',
    headers: { 'x-oneaster-dev-github-callback': expected },
  });
  const ordinary = await sendRequest(headers, undefined, '/health/live?check=1');
  const received: unknown = JSON.parse(ordinary.body);
  expect(received).toMatchObject({ url: '/health/live?check=1' });
  expect(received).not.toHaveProperty('headers.x-oneaster-dev-github-callback');
});

afterEach(async () => {
  await proxy?.close();
  proxy = undefined;
  for (const connection of connections) connection.destroy();
  if (upstream.listening)
    await new Promise<void>((resolve) => {
      upstream.close(() => resolve());
    });
});

test('the proxy connects to an IPv6 Next listener while keeping the browser on IPv4', async () => {
  await new Promise<void>((resolve) => {
    upstream.close(() => resolve());
  });
  upstream.listen(0, '::1');
  await once(upstream, 'listening');
  const address = upstream.address();
  if (!address || typeof address === 'string') throw new Error('Missing upstream address');
  proxy = await startDevProxy({
    origin,
    nextPort: address.port,
    nextHostname: '::1',
    clientIpHeader: 'x-oneaster-client-ip',
  });
  const response = await sendRequest();
  expect(response.status).toBe(200);
  expect(JSON.parse(response.body)).toMatchObject({ headers: { host: origin.host } });
});

test('development refuses a changing browser port before launching Next', async () => {
  const child = spawn(process.execPath, ['scripts/start-dev-server.ts'], {
    env: { ...process.env, ONEASTER_APP_ORIGIN: 'http://127.0.0.1:9091' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let error = '';
  child.stderr?.on('data', (chunk) => {
    error += String(chunk);
  });
  const [code] = await once(child, 'exit');
  expect(code).not.toBe(0);
  expect(error).toContain('Development origin must use port 9090.');
});

function sendRequest(headers: IncomingHttpHeaders = {}, body?: string, path = '/') {
  return new Promise<{ status: number; body: string }>((resolve, reject) => {
    const send = origin.protocol === 'https:' ? httpsRequest : httpRequest;
    const outgoing = send(
      new URL(path, origin),
      { method: body ? 'POST' : 'GET', headers, rejectUnauthorized: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on('data', (chunk: Buffer) => chunks.push(chunk));
        response.on('error', reject);
        response.on('end', () =>
          resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString() }),
        );
      },
    );
    outgoing.on('error', reject);
    outgoing.end(body);
  });
}

function upgrade(path: string, requestOrigin = origin.origin) {
  return new Promise<{ socket: Duplex; head: Buffer }>((resolve, reject) => {
    const outgoing = httpRequest(new URL(path, origin), {
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        Origin: requestOrigin,
        'x-oneaster-client-ip': '203.0.113.99',
      },
    });
    outgoing.on('upgrade', (_response, socket, head) => resolve({ socket, head }));
    outgoing.on('error', reject);
    outgoing.end();
  });
}

function nextUpgrade() {
  upstream.on('upgrade', (incoming, socket) => {
    socket.write(
      'HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n',
    );
    socket.on('data', (data) => socket.write(data));
    socket.on('error', () => socket.destroy());
    socket.write(JSON.stringify(incoming.headers));
  });
}

test('development registration requests replace forged client addresses with the socket IP', async () => {
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'X-OneAster-Client-IP' });
  const result = await sendRequest(
    {
      Origin: origin.origin,
      'Content-Type': 'application/json',
      'x-oneaster-client-ip': '203.0.113.99, 203.0.113.98',
      'x-forwarded-for': '203.0.113.99',
      'x-real-ip': '203.0.113.98',
      'x-oneaster-login-proxy-token': 'forged-browser-proxy-credential',
      'x-forwarded-host': 'attacker.example',
      'x-forwarded-proto': 'https',
      'x-forwarded-port': '1',
      forwarded: 'for=203.0.113.99',
    },
    '{"username":"alice"}',
  );
  expect(result.status).toBe(200);
  const data = JSON.parse(result.body);
  expect(data.method).toBe('POST');
  expect(data.body).toBe('{"username":"alice"}');
  expect(data.headers['x-oneaster-client-ip']).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
  expect(data.headers['x-forwarded-for']).toBe(data.headers['x-oneaster-client-ip']);
  expect(data.headers['x-real-ip']).toBe(data.headers['x-oneaster-client-ip']);
  expect(data.headers.forwarded).toBeUndefined();
  expect(data.headers['x-oneaster-login-proxy-token']).toBeUndefined();
  expect(data.headers.origin).toBe(origin.origin);
  expect(data.headers.host).toBe(origin.host);
  expect(data.headers['x-forwarded-host']).toBe(origin.host);
  expect(data.headers['x-forwarded-proto']).toBe('http');
  expect(data.headers['x-forwarded-port']).toBe(origin.port);
});

test('HTTPS development forwards the secure public origin to the loopback Next server', async () => {
  origin.protocol = 'https:';
  proxy = await startDevProxy({
    origin,
    nextPort,
    clientIpHeader: 'x-oneaster-client-ip',
    tls: {
      key: readFileSync('e2e/support/tls/local-test-key.pem'),
      cert: readFileSync('e2e/support/tls/local-test-cert.pem'),
    },
  });
  const result = await sendRequest({ Origin: origin.origin });
  expect(result.status).toBe(200);
  const data = JSON.parse(result.body);
  expect(data.headers.origin).toBe(origin.origin);
  expect(data.headers['x-forwarded-proto']).toBe('https');
  expect(data.headers['x-oneaster-client-ip']).toMatch(/^(::ffff:)?127\.0\.0\.1$/);
});

test('an unrelated Host cannot borrow the trusted development ingress', async () => {
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
  expect((await sendRequest({ host: 'attacker.example' })).status).toBe(421);
  expect(requests).toBe(0);
});

test('a stopped Next server returns a bounded gateway error', async () => {
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
  await new Promise<void>((resolve) => {
    upstream.close(() => resolve());
  });
  expect(await sendRequest()).toEqual({ status: 502, body: '' });
});

test('a delayed Next response survives the previous two-minute proxy cutoff', async () => {
  const setTimeout = Reflect.get(ClientRequest.prototype, 'setTimeout');
  vi.spyOn(ClientRequest.prototype, 'setTimeout').mockImplementation(function (
    this: ClientRequest,
    milliseconds,
    callback,
  ) {
    return setTimeout.call(this, milliseconds / 100, callback);
  });
  upstream.removeAllListeners('request');
  upstream.on('request', (_request, response) => {
    void delay(1_500).then(() => response.end('Completed'));
  });
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });

  expect(await sendRequest()).toEqual({ status: 200, body: 'Completed' });
});

test('HMR upgrades retain the public origin and close their sockets on shutdown', async () => {
  nextUpgrade();
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
  const { socket, head } = await upgrade('/_next/hmr?test=1');
  const data: unknown = head.length > 0 ? head : (await once(socket, 'data'))[0];
  if (!Buffer.isBuffer(data)) throw new Error('Missing upgrade data');
  expect(JSON.parse(data.toString())).toMatchObject({
    origin: origin.origin,
    host: origin.host,
    'x-oneaster-client-ip': expect.stringMatching(/^(::ffff:)?127\.0\.0\.1$/),
  });
  const received = once(socket, 'data');
  socket.write('hot-update');
  expect(String((await received)[0])).toBe('hot-update');
  const closed = once(socket, 'close');
  await proxy.close();
  proxy = undefined;
  await closed;
  expect(await assertPortAvailable(Number(origin.port))).toBe(Number(origin.port));
});

test.each([
  { path: '/api/upgrade', requestOrigin: undefined },
  { path: '/_next/hmr', requestOrigin: 'http://attacker.example' },
])(
  'development rejects an unauthorized upgrade $path from $requestOrigin',
  async ({ path, requestOrigin }) => {
    nextUpgrade();
    proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
    await expect(upgrade(path, requestOrigin)).rejects.toMatchObject({ code: 'ECONNRESET' });
    expect(connections.size).toBe(0);
  },
);

test('the development launcher rejects LAN HTTP before exposing an authentication listener', async () => {
  const child = spawn(process.execPath, ['scripts/start-dev-server.ts'], {
    env: { ...process.env, ONEASTER_APP_ORIGIN: 'http://192.168.110.207:4187' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let error = '';
  child.stderr?.on('data', (chunk) => {
    error += String(chunk);
  });
  const [code] = await once(child, 'exit');
  expect(code).not.toBe(0);
  expect(error).toContain(
    'Development authentication requires a loopback HTTP origin or an HTTPS origin.',
  );
});

test('IPv6 loopback authentication remains reachable through its configured origin', async () => {
  origin = new URL(`http://[::1]:${await assertPortAvailable(0)}`);
  proxy = await startDevProxy({ origin, nextPort, clientIpHeader: 'x-oneaster-client-ip' });
  const result = await sendRequest({ Origin: origin.origin });
  expect(result.status).toBe(200);
  expect(JSON.parse(result.body).headers['x-oneaster-client-ip']).toBe('::1');
});

test('HTTPS configuration without certificate paths fails before launching Next', async () => {
  const child = spawn(process.execPath, ['scripts/start-dev-server.ts'], {
    env: {
      ...process.env,
      ONEASTER_APP_ORIGIN: 'https://192.168.110.207:4187',
      ONEASTER_DEV_TLS_KEY: '',
      ONEASTER_DEV_TLS_CERT: '',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let error = '';
  child.stderr?.on('data', (chunk) => {
    error += String(chunk);
  });
  const [code] = await once(child, 'exit');
  expect(code).not.toBe(0);
  expect(error).toContain(
    'HTTPS development requires ONEASTER_DEV_TLS_KEY and ONEASTER_DEV_TLS_CERT.',
  );
});
