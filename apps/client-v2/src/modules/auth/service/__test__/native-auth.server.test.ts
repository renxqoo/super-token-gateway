import { describe, expect, it } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  fetchUrl,
  environment,
  makeJar,
  now,
  queueFetch,
  response,
} from '../../testing/auth-fixtures.server';

const nativeStatus = {
  register_enabled: true,
  password_register_enabled: true,
  password_login_enabled: true,
  password_login_encryption_enabled: false,
  email_verification: false,
  turnstile_check: false,
};
const nativeUser = { id: 7, username: 'aster', display_name: 'Aster' };
function loginBundle(refresh = 'sid.secret', expires = now + 900000) {
  const result = response(
    {
      access_token: 'header.payload.signature',
      token_type: 'Bearer',
      access_expires_at: expires / 1000,
      user: nativeUser,
      session: { sid: 'sid', expires_at: (now + 2592000000) / 1000 },
    },
    {
      headers: {
        'set-cookie': `new_api_refresh=${refresh}; Path=/api/user/auth; HttpOnly; SameSite=Strict`,
      },
    },
  );
  result.headers.set(
    'set-cookie',
    `new_api_refresh=${refresh}; Path=/api/user/auth; HttpOnly; SameSite=Strict`,
  );
  return result;
}
function service(fetcher: typeof fetch, clock = () => now) {
  return createAuthService(
    readAuthConfig({
      ...environment,
      ONEASTER_API_ORIGIN: 'https://gateway.example/gateway-test',
      ONEASTER_LOGIN_PROXY_TOKEN: undefined,
    }),
    {
      fetch: fetcher,
      clock,
      requestHeaders: new Headers({
        'x-oneaster-client-ip': '203.0.113.7',
        origin: environment.ONEASTER_APP_ORIGIN,
        'user-agent': 'native-test',
      }),
    },
  );
}
describe('native gateway authentication', () => {
  it('logs in with native identity and retains credentials only in the encrypted HttpOnly cookie', async () => {
    const fetcher = queueFetch(
      response(nativeStatus),
      response({ enabled: false }),
      loginBundle(),
      response(nativeUser),
    );
    const { jar, calls } = makeJar();
    const result = await service(fetcher).login({ username: 'aster', password: 'password' }, jar);
    expect(result).toMatchObject({
      ok: true,
      data: {
        user: { id: '7', displayName: 'Aster', issuer: 'https://gateway.example/gateway-test' },
        accessExpiresAt: now + 900000,
        sessionExpiresAt: now + 2592000000,
      },
    });
    expect(fetcher.mock.calls.map(([url]) => fetchUrl(url))).toEqual(
      ['/api/status', '/api/user/login/encryption-key', '/api/user/login', '/api/user/self'].map(
        (path) => `https://gateway.example/gateway-test${path}`,
      ),
    );
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).has('x-oneaster-login-proxy-token')).toBe(
      false,
    );
    expect(calls[0].options.httpOnly).toBe(true);
    expect(JSON.stringify(result)).not.toMatch(/header.payload|sid.secret/);
    expect(JSON.stringify(calls)).not.toMatch(/header.payload|sid.secret/);
  });
  it('refreshes expired access using the native cookie, preserves Origin and persists rotation', async () => {
    const fetcher = queueFetch(
      response(nativeStatus),
      response({ enabled: false }),
      loginBundle(),
      response(nativeUser),
      loginBundle('sid.rotated', now + 1800000),
      response(nativeUser),
      response(null),
    );
    let time = now;
    const api = service(fetcher, () => time);
    const { jar } = makeJar();
    expect((await api.login({ username: 'aster', password: 'password' }, jar)).ok).toBe(true);
    time += 900001;
    expect(await api.restore(jar)).toMatchObject({
      ok: true,
      data: { accessExpiresAt: now + 1800000 },
    });
    const headers = new Headers(fetcher.mock.calls[4][1]?.headers);
    expect(headers.get('cookie')).toBe('new_api_refresh=sid.secret');
    expect(headers.get('origin')).toBe(environment.ONEASTER_APP_ORIGIN);
    expect(headers.get('x-auth-session')).toBe('sid');
    expect(await api.logout(jar)).toEqual({ ok: true, data: null });
    expect(new Headers(fetcher.mock.calls[6][1]?.headers).get('cookie')).toBe(
      'new_api_refresh=sid.rotated',
    );
  });
  it('treats native HTTP 200 success:false as a business failure', async () => {
    const fetcher = queueFetch(
      new Response(JSON.stringify({ success: false, message: 'denied' }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(await service(fetcher).getStatus()).toMatchObject({
      ok: false,
      error: { kind: 'business', message: 'denied' },
    });
  });
  it('does not establish authentication from a pending verification flow', async () => {
    const fetcher = queueFetch(
      response(nativeStatus),
      response({ enabled: false }),
      response({ require_verification: true, flow_token: 'pending', methods: ['totp'] }),
    );
    const { jar, calls } = makeJar();
    expect(
      await service(fetcher).login({ username: 'aster', password: 'password' }, jar),
    ).toMatchObject({ ok: false, error: { kind: 'verification-required' } });
    expect(calls).toHaveLength(0);
  });
});

it('never sends credentials when the encryption capability is malformed', async () => {
  for (const capability of [
    {},
    { enabled: 'false' },
    { enabled: true, kid: 'k', public_key: 'invalid' },
  ]) {
    const fetcher = queueFetch(response(nativeStatus), response(capability));
    const { jar, calls } = makeJar();
    expect(
      await service(fetcher).login({ username: 'aster', password: 'password' }, jar),
    ).toMatchObject({ ok: false, error: { kind: 'invalid-response' } });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(calls).toHaveLength(0);
  }
});

it('returns restoring during SSR without rotating an expired access cookie', async () => {
  const fetcher = queueFetch(
    response(nativeStatus),
    response({ enabled: false }),
    loginBundle(),
    response(nativeUser),
  );
  let time = now;
  const api = service(fetcher, () => time);
  const { jar, calls } = makeJar();
  await api.login({ username: 'aster', password: 'password' }, jar);
  time += 900001;
  expect(await api.getSnapshot(jar)).toEqual({ status: 'restoring' });
  expect(fetcher).toHaveBeenCalledTimes(4);
  expect(calls).toHaveLength(1);
});

it('preserves a refresh cookie on transient failure and clears it only on native revocation', async () => {
  const fetcher = queueFetch(
    response(nativeStatus),
    response({ enabled: false }),
    loginBundle(),
    response(nativeUser),
    response(null, { status: 503 }),
    response(null, { status: 401 }),
  );
  let time = now;
  const api = service(fetcher, () => time);
  const { jar, calls } = makeJar();
  await api.login({ username: 'aster', password: 'password' }, jar);
  time += 900001;
  expect(await api.restore(jar)).toMatchObject({ ok: false, error: { kind: 'network' } });
  expect(calls).toHaveLength(1);
  expect(await api.restore(jar)).toEqual({ ok: true, data: null });
  expect(calls[1].value).toBe('');
});

it('concurrent restores persist the deterministic native successor in both responses', async () => {
  const loginFetch = queueFetch(
    response(nativeStatus),
    response({ enabled: false }),
    loginBundle(),
    response(nativeUser),
  );
  const initial = makeJar();
  await service(loginFetch).login({ username: 'aster', password: 'password' }, initial.jar);
  const first = makeJar(initial.jar.getAll('oneaster-session'));
  const second = makeJar(initial.jar.getAll('oneaster-session'));
  const firstFetch = queueFetch(
    loginBundle('sid.same-successor', now + 1800000),
    response(nativeUser),
    response(null),
  );
  const secondFetch = queueFetch(
    loginBundle('sid.same-successor', now + 1800000),
    response(nativeUser),
    response(null),
  );
  const firstService = service(firstFetch, () => now + 900001);
  const secondService = service(secondFetch, () => now + 900001);
  const results = await Promise.all([
    firstService.restore(first.jar),
    secondService.restore(second.jar),
  ]);
  expect(results.every((result) => result.ok)).toBe(true);
  await Promise.all([firstService.logout(first.jar), secondService.logout(second.jar)]);
  for (const fetcher of [firstFetch, secondFetch]) {
    expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('cookie')).toBe(
      'new_api_refresh=sid.secret',
    );
    expect(new Headers(fetcher.mock.calls[2][1]?.headers).get('cookie')).toBe(
      'new_api_refresh=sid.same-successor',
    );
  }
});

it('does not switch identity when refresh returns another session', async () => {
  const loginFetch = queueFetch(
    response(nativeStatus),
    response({ enabled: false }),
    loginBundle(),
    response(nativeUser),
  );
  const initial = makeJar();
  await service(loginFetch).login({ username: 'aster', password: 'password' }, initial.jar);
  const changed = response(
    {
      access_token: 'header.payload.signature',
      token_type: 'Bearer',
      access_expires_at: (now + 1800000) / 1000,
      user: nativeUser,
      session: { sid: 'other', expires_at: (now + 2592000000) / 1000 },
    },
    { headers: { 'set-cookie': 'new_api_refresh=other.secret; HttpOnly' } },
  );
  const fetcher = queueFetch(changed);
  expect(await service(fetcher, () => now + 900001).restore(initial.jar)).toEqual({
    ok: true,
    data: null,
  });
  expect(initial.jar.getAll('oneaster-session')).toEqual([]);
  expect(fetcher).toHaveBeenCalledOnce();
});

it('forwards the actual Referer fallback without inventing an Origin', async () => {
  const initial = makeJar();
  await service(
    queueFetch(
      response(nativeStatus),
      response({ enabled: false }),
      loginBundle(),
      response(nativeUser),
    ),
  ).login({ username: 'aster', password: 'password' }, initial.jar);
  const fetcher = queueFetch(response(null));
  const api = createAuthService(
    readAuthConfig({ ...environment, ONEASTER_API_ORIGIN: 'https://gateway.example/gateway-test' }),
    {
      fetch: fetcher,
      clock: () => now,
      requestHeaders: new Headers({
        'x-oneaster-client-ip': '203.0.113.7',
        referer: 'http://localhost:4187/en/console',
      }),
    },
  );
  expect(await api.logout(initial.jar)).toEqual({ ok: true, data: null });
  const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(headers.has('origin')).toBe(false);
  expect(headers.get('referer')).toBe('http://localhost:4187/en/console');
});

it('a transient self failure cannot lose a rotated refresh token beyond the replay window', async () => {
  const fetcher = queueFetch(
    response(nativeStatus),
    response({ enabled: false }),
    loginBundle(),
    response(nativeUser),
    loginBundle('sid.rotated', now + 1800000),
    response(null, { status: 503 }),
    response(nativeUser),
    response(null),
  );
  let time = now;
  const api = service(fetcher, () => time);
  const { jar, calls } = makeJar();
  expect((await api.login({ username: 'aster', password: 'password' }, jar)).ok).toBe(true);
  time += 900001;
  expect(await api.restore(jar)).toMatchObject({ ok: false, error: { kind: 'network' } });
  expect(calls).toHaveLength(2);
  time += 31000;
  expect(await api.restore(jar)).toMatchObject({
    ok: true,
    data: { user: { id: '7', issuer: 'https://gateway.example/gateway-test' } },
  });
  expect(fetchUrl(fetcher.mock.calls[6][0])).toBe(
    'https://gateway.example/gateway-test/api/user/self',
  );
  expect(await api.logout(jar)).toEqual({ ok: true, data: null });
  expect(new Headers(fetcher.mock.calls[7][1]?.headers).get('cookie')).toBe(
    'new_api_refresh=sid.rotated',
  );
});
