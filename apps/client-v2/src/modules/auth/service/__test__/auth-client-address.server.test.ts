import { Buffer } from 'node:buffer';
import { createServer, request as httpRequest } from 'node:http';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { describe, expect, it } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  environment,
  bundle,
  now,
  fetchUrl,
  makeJar,
  queueFetch,
  response,
  status,
  user,
} from '../../testing/auth-fixtures.server';

const settings = { ...environment, ONEASTER_CLIENT_IP_HEADER: 'x-oneaster-client-ip' };

describe('trusted client addresses', () => {
  it.each(['203.0.113.7', '2001:db8::7', '::ffff:192.0.2.7'])(
    'forwards only the trusted single address %s',
    async (address) => {
      const fetcher = queueFetch(response(status));
      const auth = createAuthService(
        readAuthConfig({ ...settings, ONEASTER_CLIENT_IP_HEADER: 'X-OneAster-Client-IP' }),
        {
          fetch: fetcher,
          requestHeaders: new Headers({
            'x-oneaster-client-ip': address,
            'x-forwarded-for': '198.51.100.99, 192.0.2.99',
            'x-real-ip': '198.51.100.99',
            forwarded: 'for=198.51.100.99',
          }),
        },
      );
      expect(await auth.getStatus()).toMatchObject({ ok: true });
      const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
      expect(headers.get('x-forwarded-for')).toBe(address);
      expect(headers.get('x-real-ip')).toBe(address);
      expect(headers.has('forwarded')).toBe(false);
      expect(headers.has('x-oneaster-client-ip')).toBe(false);
    },
  );

  it('rejects duplicate trusted IP headers instead of selecting one value', async () => {
    const headers = new Headers({ 'x-oneaster-client-ip': '203.0.113.7' });
    headers.append('x-oneaster-client-ip', '203.0.113.8');
    const fetcher = queueFetch();
    const auth = createAuthService(readAuthConfig(settings), {
      requestHeaders: headers,
      fetch: fetcher,
    });
    expect(await auth.getStatus()).toEqual({ ok: false, error: { kind: 'configuration' } });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([
    undefined,
    '',
    'unknown',
    '203.0.113.7, 203.0.113.8',
    '203.0.113.7:1234',
    '[2001:db8::7]',
    'fe80::1%eth0',
  ])('rejects missing or ambiguous client address %s without changing cookies', async (value) => {
    const fetcher = queueFetch(response(status));
    const headers = new Headers();
    if (value !== undefined) headers.set('x-oneaster-client-ip', value);
    const auth = createAuthService(readAuthConfig(settings), {
      fetch: fetcher,
      requestHeaders: headers,
    });
    const { jar, calls } = makeJar([{ name: 'oneaster-session', value: 'existing' }]);
    expect(await auth.getStatus()).toEqual({ ok: false, error: { kind: 'configuration' } });
    expect(await auth.restore(jar)).toEqual({ ok: false, error: { kind: 'configuration' } });
    expect(calls).toHaveLength(0);
    expect(fetcher).not.toHaveBeenCalled();
  });

  it.each([undefined, '', 'bad header', 'x-ip\nvalue', 'x'.repeat(129)])(
    'requires an explicit valid trusted header name %s',
    (header) => {
      expect(readAuthConfig({ ...settings, ONEASTER_CLIENT_IP_HEADER: header })).toEqual({
        ok: false,
        error: { kind: 'configuration' },
        cookieName: 'oneaster-session',
        invalidFields: ['ONEASTER_CLIENT_IP_HEADER'],
      });
    },
  );

  it('keeps different clients out of the same upstream IP rate limit bucket', async () => {
    const addresses: string[] = [];
    const counts = new Map<string, number>();
    const upstream = createServer((request, outgoing) => {
      const address = String(request.headers['x-forwarded-for'] ?? request.socket.remoteAddress);
      addresses.push(address);
      const count = (counts.get(address) ?? 0) + 1;
      counts.set(address, count);
      if (count > 2) {
        outgoing.writeHead(429, { 'Retry-After': '30' }).end();
      } else {
        outgoing.writeHead(200, { 'Content-Type': 'application/json' });
        outgoing.end(JSON.stringify({ success: true, data: status }));
      }
    });
    await new Promise<void>((resolve, reject) => {
      upstream.once('error', reject);
      upstream.listen(0, '127.0.0.1', resolve);
    });
    try {
      const bound = upstream.address();
      if (!bound || typeof bound === 'string') throw new Error('Missing test listener');
      for (const address of ['203.0.113.7', '203.0.113.8', '2001:db8::9']) {
        const auth = createAuthService(
          readAuthConfig({ ...settings, ONEASTER_API_ORIGIN: `http://127.0.0.1:${bound.port}` }),
          {
            requestHeaders: new Headers({ 'x-oneaster-client-ip': address }),
            fetch: fetchOverHttp,
          },
        );
        expect(await auth.getStatus()).toMatchObject({ ok: true });
      }
      expect(addresses).toEqual(['203.0.113.7', '203.0.113.8', '2001:db8::9']);
    } finally {
      upstream.closeAllConnections();
      await new Promise<void>((resolve, reject) => {
        upstream.close((error) => (error ? reject(error) : resolve()));
      });
    }
  });
});

const fetchOverHttp: typeof fetch = (url, init) =>
  new Promise((resolve, reject) => {
    const request = httpRequest(
      fetchUrl(url),
      { method: init?.method, headers: Object.fromEntries(new Headers(init?.headers)) },
      (incoming) => {
        const chunks: Buffer[] = [];
        incoming.on('data', (chunk: Buffer) => chunks.push(chunk));
        incoming.on('error', reject);
        incoming.on('end', () =>
          resolve(
            httpResponse(Buffer.concat(chunks), {
              status: incoming.statusCode,
              headers: {
                'content-type': incoming.headers['content-type'] ?? '',
                ...(incoming.headers['set-cookie']
                  ? { 'set-cookie': incoming.headers['set-cookie'][0] }
                  : {}),
              },
            }),
          ),
        );
      },
    );
    request.on('error', reject);
    request.end(typeof init?.body === 'string' ? init.body : undefined);
  });

it('native gateway login uses the unified API origin and forwards only the verified address and never proxy credentials', async () => {
  const fetcher = queueFetch(
    response(status),
    response({ enabled: false }),
    bundle(),
    response(user),
  );
  const apiOrigin = 'http://127.0.0.1:8081';
  const proxyToken = 'isolated-login-proxy-token-0123456789';
  const auth = createAuthService(
    readAuthConfig({
      ...settings,
      ONEASTER_API_ORIGIN: apiOrigin,
      ONEASTER_LOGIN_PROXY_TOKEN: proxyToken,
    }),
    {
      fetch: fetcher,
      clock: () => now,
      requestHeaders: new Headers({
        'x-oneaster-client-ip': '203.0.113.7',
        'x-oneaster-login-proxy-token': 'browser-forgery',
        'x-forwarded-for': '198.51.100.99',
        'x-real-ip': '198.51.100.99',
      }),
    },
  );
  const { jar } = makeJar();
  expect(await auth.login({ username: 'aster', password: 'test-password' }, jar)).toMatchObject({
    ok: true,
  });
  expect(fetchUrl(fetcher.mock.calls[0][0])).toBe(`${apiOrigin}/api/status`);
  expect(fetchUrl(fetcher.mock.calls[1][0])).toBe(`${apiOrigin}/api/user/login/encryption-key`);
  expect(fetchUrl(fetcher.mock.calls[2][0])).toBe(`${apiOrigin}/api/user/login`);
  expect(fetchUrl(fetcher.mock.calls[3][0])).toBe(`${apiOrigin}/api/user/self`);
  const headers = new Headers(fetcher.mock.calls[1][1]?.headers);
  expect(headers.get('x-forwarded-for')).toBe('203.0.113.7');
  expect(headers.get('x-oneaster-login-proxy-token')).toBe(null);
  expect(headers.has('origin')).toBe(false);
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).has('x-oneaster-login-proxy-token')).toBe(
    false,
  );
});

it('the unified native gateway entry keeps a throttled client and the shared BFF address from blocking other clients', async () => {
  const addresses: string[] = [];
  const occupied = new Set(['127.0.0.1', '203.0.113.7']);
  const proxyToken = 'isolated-core-proxy-credential-0123456789';
  let loginCalls = 0;
  function coreLogin(request: IncomingMessage, outgoing: ServerResponse) {
    const forwarded = request.headers['x-forwarded-for'];
    const effective =
      typeof forwarded === 'string'
        ? forwarded.replace(/^::ffff:/, '')
        : String(request.socket.remoteAddress).replace(/^::ffff:/, '');
    addresses.push(effective);
    outgoing.setHeader('Content-Type', 'application/json');
    if (occupied.has(effective)) {
      outgoing.writeHead(429, { 'Retry-After': '600' }).end(
        JSON.stringify({
          success: false,
          data: null,
          error: {
            code: 'login_throttled',
            message: 'Try signing in later',
            type: 'oneaster_error',
          },
        }),
      );
      return;
    }
    outgoing.setHeader('Set-Cookie', 'new_api_refresh=sid.secret; HttpOnly; Path=/api/user/auth');
    outgoing.end(
      JSON.stringify({
        success: true,
        data: {
          access_token: 'header.payload.signature',
          token_type: 'Bearer',
          access_expires_at: (now + 900000) / 1000,
          session: { sid: 'sid', expires_at: (now + 2592000000) / 1000 },
          user: { id: '7', username: 'aster', admin: false },
        },
      }),
    );
  }
  const core = createServer((request, outgoing) => {
    if (request.url === '/api/user/login/encryption-key') {
      outgoing.setHeader('Content-Type', 'application/json');
      outgoing.end(JSON.stringify({ success: true, data: { enabled: false } }));
      return;
    }
    if (request.url === '/api/user/self') {
      outgoing.setHeader('Content-Type', 'application/json');
      outgoing.end(JSON.stringify({ success: true, data: user }));
      return;
    }
    if (request.url === '/api/status') {
      outgoing.setHeader('Content-Type', 'application/json');
      outgoing.end(JSON.stringify({ success: true, data: status }));
      return;
    }
    loginCalls++;
    coreLogin(request, outgoing);
  });
  try {
    const apiOrigin = await listenOrigin(core);
    for (const address of ['203.0.113.7', '203.0.113.8', '2001:db8::9']) {
      const auth = createAuthService(
        readAuthConfig({
          ...settings,
          ONEASTER_API_ORIGIN: apiOrigin,
          ONEASTER_LOGIN_PROXY_TOKEN: proxyToken,
        }),
        {
          fetch: fetchOverHttp,
          clock: () => now,
          requestHeaders: new Headers({
            'x-oneaster-client-ip': address,
            'x-oneaster-login-proxy-token': 'browser-forgery',
            'x-forwarded-for': '203.0.113.7',
          }),
        },
      );
      const { jar, calls } = makeJar();
      const result = await auth.login({ username: 'aster', password: 'isolated-placeholder' }, jar);
      if (address === '203.0.113.7') {
        expect(result).toMatchObject({ ok: false, error: { kind: 'rate-limited' } });
        expect(calls).toHaveLength(0);
      } else {
        expect(result).toMatchObject({ ok: true });
      }
      expect(JSON.stringify(result)).not.toContain(proxyToken);
    }
    expect(addresses).toEqual(['203.0.113.7', '203.0.113.8', '2001:db8::9']);
    expect(loginCalls).toBe(3);
  } finally {
    core.closeAllConnections();
    await new Promise<void>((resolve, reject) => {
      core.close((error) => (error ? reject(error) : resolve()));
    });
  }
});

async function listenOrigin(server: ReturnType<typeof createServer>) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing isolated test listener');
  return `http://127.0.0.1:${address.port}`;
}

function httpResponse(body: Buffer, init: ResponseInit) {
  const result = new Response(new Uint8Array(body), init);
  const cookie = new Headers(init.headers).get('set-cookie');
  if (cookie) result.headers.set('set-cookie', cookie);
  return result;
}
