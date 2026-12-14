import { createAuthRequest } from '../../../src/modules/auth/service/create-auth-request.server';
import { gatewayHttpRequest } from '../gateway-http-request';
import { request as httpsRequest } from 'node:https';
import { readAuthTestTls } from '../read-auth-test-tls';
import { startAuthTestUpstream } from '../start-auth-test-upstream';
import { closeAuthTestServer } from '../listen-auth-test-server';
import { createServer } from 'node:http';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';
import { createAuthTestAccount, createAuthTestState } from '../create-auth-test-state';
import { dispatchGatewayUpstream } from '../dispatch-gateway-upstream';
import { request as httpRequest } from 'node:http';

const account = createAuthTestAccount('auth', '100');
const state = createAuthTestState();
state.accounts.set(account.username, account);
let origin = '';
const server = createServer((request, response) => {
  void dispatchGatewayUpstream(request, response, state);
});
beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, '127.0.0.1', resolve);
  });
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing local port');
  origin = `http://127.0.0.1:${address.port}`;
});
afterAll(async () => {
  server.closeAllConnections();
  await new Promise<void>((resolve) => {
    server.close(() => resolve());
  });
});
function refresh(token: string, sid = account.sid) {
  return studioHttpRequest(`${origin}/api/user/auth/refresh`, {
    method: 'POST',
    headers: { Cookie: `new_api_refresh=${token}`, 'X-Auth-Session': sid },
  });
}
it('native login returns JWT session and HttpOnly refresh cookie without exposing it in JSON', async () => {
  const response = await studioHttpRequest(`${origin}/api/user/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ username: account.username, password: account.password }),
  });
  const payload: unknown = await response.json();
  expect(payload).toMatchObject({
    success: true,
    data: { access_token: account.token, session: { sid: account.sid } },
  });
  expect(JSON.stringify(payload)).not.toContain(account.refreshToken);
  expect(response.cookie).toContain('HttpOnly; Secure; SameSite=Strict');
});
it('refresh rejects a wrong cookie even with a valid bearer while self accepts bearer', async () => {
  const headers = {
    Authorization: `Bearer ${account.token}`,
    Cookie: 'new_api_refresh=wrong',
    'X-Auth-Session': account.sid,
  };
  const response = await studioHttpRequest(`${origin}/api/user/auth/refresh`, {
    method: 'POST',
    headers,
  });
  expect(response.status).toBe(401);
  expect(await response.json()).toEqual({ success: false, message: 'Please sign in' });
  expect((await studioHttpRequest(`${origin}/api/user/self`, { headers })).status).toBe(200);
});
it('refresh rotates once and only accepts previous token during the deterministic five second window', async () => {
  const old = account.refreshToken;
  expect((await refresh(old, 'wrong-session')).status).toBe(401);
  const before = account.refreshCount;
  expect((await refresh(old)).status).toBe(200);
  expect(account.refreshCount).toBe(before + 1);
  const rotated = account.refreshToken;
  expect(rotated).not.toBe(old);
  expect((await refresh(old)).status).toBe(200);
  expect(account.refreshToken).toBe(rotated);
  const timestamp = account.refreshedAt;
  vi.spyOn(Date, 'now').mockReturnValue(timestamp + 5000);
  expect((await refresh(old)).status).toBe(401);
  expect((await refresh(rotated)).status).toBe(200);
});
it('logout revokes access and refresh and deletes the native cookie', async () => {
  const response = await studioHttpRequest(`${origin}/api/user/auth/logout`, {
    method: 'POST',
    headers: { Cookie: `new_api_refresh=${account.refreshToken}`, 'X-Auth-Session': account.sid },
  });
  expect(response.status).toBe(200);
  expect(response.cookie).toContain('Max-Age=0');
  expect((await refresh(account.refreshToken)).status).toBe(401);
  expect(
    (
      await studioHttpRequest(`${origin}/api/user/self`, {
        headers: { Authorization: `Bearer ${account.token}` },
      })
    ).status,
  ).toBe(401);
});

function studioHttpRequest(url: string, init: RequestInit = {}) {
  return new Promise<{ status: number; cookie: string; json: () => Promise<unknown> }>(
    (resolve, reject) => {
      const connection = httpRequest(
        url,
        { method: init.method, headers: Object.fromEntries(new Headers(init.headers)) },
        (incoming) => {
          let body = '';
          incoming.setEncoding('utf8');
          incoming.on('data', (chunk: string) => {
            body += chunk;
          });
          incoming.once('end', () =>
            resolve({
              status: incoming.statusCode ?? 500,
              cookie: incoming.headers['set-cookie']?.join('; ') ?? '',
              json: () => Promise.resolve(JSON.parse(body)),
            }),
          );
        },
      );
      connection.once('error', reject);
      connection.end(typeof init.body === 'string' ? init.body : null);
    },
  );
}

it('origin protection keeps deployment prefix and query-bearing refresh requests inside the same check', async () => {
  const local = createAuthTestAccount('origin', '101');
  const auth = createAuthTestState();
  auth.accounts.set(local.username, local);
  const tls = readAuthTestTls();
  const actualOrigin = 'https://oneaster-browser.test';
  const upstream = await startAuthTestUpstream(auth, tls.options, actualOrigin);
  try {
    const headers = {
      Cookie: `new_api_refresh=${local.refreshToken}`,
      'X-Auth-Session': local.sid,
    };
    const target = `${upstream.origin}/gateway-test/api/user/auth/refresh?test=1`;
    expect(await tlsStatus(target, headers, tls.options.cert)).toBe(403);
    expect(
      await tlsStatus(target, { ...headers, Origin: 'https://foreign.test' }, tls.options.cert),
    ).toBe(403);
    expect(await tlsStatus(target, { ...headers, Origin: actualOrigin }, tls.options.cert)).toBe(
      200,
    );
  } finally {
    await closeAuthTestServer(upstream.server);
  }
});
function tlsStatus(url: string, headers: Record<string, string>, ca: Buffer) {
  return new Promise<number>((resolve, reject) => {
    const connection = httpsRequest(url, { method: 'POST', headers, ca }, (response) => {
      response.resume();
      response.once('end', () => resolve(response.statusCode ?? 500));
    });
    connection.once('error', reject);
    connection.end();
  });
}

it('native HTTP200 business failure refuses authentication without returning credentials', async () => {
  const local = createAuthTestAccount('business-failure', '110');
  local.self = 'business-failure';
  state.accounts.set(local.username, local);
  const raw = await gatewayHttpRequest(`${origin}/api/user/self`, {
    headers: { Authorization: `Bearer ${local.token}` },
  });
  expect(raw.status).toBe(200);
  expect(raw.headers.has('set-cookie')).toBe(false);
  expect(await raw.json()).toEqual({ success: false, message: 'Request failed' });
  const result = await createAuthRequest(
    { upstreamUrl: origin, timeoutMs: 10000, clientIp: '127.0.0.1' },
    gatewayHttpRequest,
    Date.now,
  )({
    endpoint: 'self',
    session: { accessToken: local.token, refreshToken: local.refreshToken, sid: local.sid },
  });
  expect(result).toMatchObject({ ok: false, error: { kind: 'business' } });
  expect(JSON.stringify(result)).not.toContain(local.token);
  expect(JSON.stringify(result)).not.toContain(local.refreshToken);
});
