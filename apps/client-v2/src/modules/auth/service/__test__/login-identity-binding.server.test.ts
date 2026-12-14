import { expect, test, vi } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { createSessionCookie } from '../create-session-cookie.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  bundle,
  environment,
  issuer,
  makeJar,
  now,
  queueFetch,
  response,
  session,
  status,
  user,
} from '../../testing/auth-fixtures.server';

const configuration = readAuthConfig(environment);
if (!configuration.ok) throw new Error('Invalid test configuration');
const config = configuration.data;
function service(fetcher: typeof fetch) {
  return createAuthService(configuration, {
    fetch: fetcher,
    clock: () => now,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
}

test('login binds the verified issuer before exposing a usable session or sealing its cookie', async () => {
  const fetcher = queueFetch(
    response(status),
    response({ enabled: false }),
    bundle({ user: { ...user, issuer: '018ff0de-cfea-40f0-9000-000000000099' } }),
    response({ ...user, username: 'confirmed-user' }),
  );
  const { jar } = makeJar();
  const result = await service(fetcher).login({ username: 'aster', password: 'password' }, jar);
  expect(result).toEqual({
    ok: true,
    data: {
      user: { id: '7', username: 'confirmed-user', displayName: 'confirmed-user', issuer },
      accessExpiresAt: session.accessExpiresAt,
      sessionExpiresAt: session.sessionExpiresAt,
    },
  });
  const sealed = await createSessionCookie(config, () => now).read(jar);
  expect(sealed).toMatchObject({ ok: true, data: { user: { issuer, id: '7' } } });
  expect(JSON.stringify(result)).not.toContain(session.accessToken);
  expect(JSON.stringify(result)).not.toContain('never-forward');
});

test('a pending me verification cannot publish login success or replace the previous cookie', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(response(status))
    .mockResolvedValueOnce(response({ enabled: false }))
    .mockResolvedValueOnce(bundle())
    .mockImplementationOnce(() => pending.promise);
  const old = { name: config.cookieName, value: 'previous-sealed-session' };
  const { jar, calls } = makeJar([old]);
  let settled = false;
  const login = service(fetcher)
    .login({ username: 'aster', password: 'password' }, jar)
    .then((result) => {
      settled = true;
      return result;
    });
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(4));
  expect(settled).toBe(false);
  expect(calls).toHaveLength(0);
  expect(jar.getAll(config.cookieName)).toEqual([old]);
  pending.resolve(response(user));
  expect(await login).toMatchObject({ ok: true, data: { user: { issuer } } });
  expect(calls).toHaveLength(1);
});

test.each([
  { value: response(null, { status: 401 }), kind: 'unauthenticated' },
  { value: response(null, { status: 403 }), kind: 'forbidden' },
  {
    value: response(null, { status: 429, headers: { 'retry-after': '60' } }),
    kind: 'rate-limited',
  },
  { value: response(null, { status: 503 }), kind: 'network' },
  {
    value: new Response(JSON.stringify({ success: false, data: null }), {
      status: 401,
      headers: { 'content-type': 'application/json' },
    }),
    kind: 'invalid-response',
  },
  { value: response({ ...user, username: '' }), kind: 'invalid-response' },
  { value: response({ ...user, id: undefined }), kind: 'invalid-response' },
  { value: response({ ...user, id: '8' }), kind: 'session-changed' },
  { value: new Error('private transport diagnostic'), kind: 'network' },
])('failed me verification preserves the old cookie: $kind', async ({ value, kind }) => {
  const old = { name: config.cookieName, value: 'previous-sealed-session' };
  const { jar, calls } = makeJar([old]);
  const fetcher = queueFetch(response(status), response({ enabled: false }), bundle(), value);
  const result = await service(fetcher).login({ username: 'aster', password: 'password' }, jar);
  expect(result).toMatchObject({ ok: false, error: { kind } });
  expect(calls).toHaveLength(0);
  expect(jar.getAll(config.cookieName)).toEqual([old]);
  expect(JSON.stringify(result)).not.toContain(session.accessToken);
  expect(JSON.stringify(result)).not.toContain('private transport diagnostic');
});

test.each([0, 1, 500, 999])(
  'a session with %sms left after me verification cannot publish success or delete the previous cookie',
  async (remainingMs) => {
    let clock = now;
    const fetcher = queueFetch(response(status), response({ enabled: false }), bundle(), () => {
      clock = session.sessionExpiresAt - remainingMs;
      return response(user);
    });
    const old = { name: config.cookieName, value: 'previous-sealed-session' };
    const { jar, calls } = makeJar([old]);
    const auth = createAuthService(configuration, {
      fetch: fetcher,
      clock: () => clock,
      requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
    });
    expect(await auth.login({ username: 'aster', password: 'password' }, jar)).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect(calls).toHaveLength(0);
    expect(jar.getAll(config.cookieName)).toEqual([old]);
  },
);

test('one full second of cookie lifetime can establish the verified login', async () => {
  let clock = now;
  const fetcher = queueFetch(response(status), response({ enabled: false }), bundle(), () => {
    clock = session.sessionExpiresAt - 1000;
    return response(user);
  });
  const { jar, calls } = makeJar();
  const auth = createAuthService(configuration, {
    fetch: fetcher,
    clock: () => clock,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
  expect(await auth.login({ username: 'aster', password: 'password' }, jar)).toMatchObject({
    ok: true,
    data: { user: { issuer } },
  });
  expect(calls).toHaveLength(1);
  expect(calls[0].options.maxAge).toBe(1);
});
