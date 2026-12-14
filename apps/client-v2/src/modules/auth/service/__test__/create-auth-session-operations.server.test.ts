import { describe, expect, it } from 'vitest';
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
  status as gatewayStatus,
  user,
} from '../../testing/auth-fixtures.server';

const configuration = readAuthConfig(environment);
if (!configuration.ok) throw new Error('Invalid test configuration');
const config = configuration.data;
async function setup(fetcher: typeof fetch, clock = now) {
  const { jar, calls } = makeJar();
  await createSessionCookie(config, () => now).write(jar, session);
  calls.length = 0;
  const service = createAuthService(configuration, {
    fetch: fetcher,
    clock: () => clock,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
  return { service, jar, calls };
}

describe('native gateway session lifecycle', () => {
  it('reads an empty jar without contacting the backend', async () => {
    const fetcher = queueFetch();
    const service = createAuthService(configuration, {
      fetch: fetcher,
      requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
    });
    const { jar } = makeJar();
    expect(await service.getSnapshot(jar)).toEqual({ status: 'anonymous' });
    expect(await service.restore(jar)).toEqual({ ok: true, data: null });
    expect(await service.authenticate(jar)).toEqual({
      ok: false,
      error: { kind: 'unauthenticated' },
    });
    expect(await service.logout(jar)).toEqual({ ok: true, data: null });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('restores only after /me confirms the cookie owner and exposes no token', async () => {
    const fetcher = queueFetch(response(user), response(user), response(user));
    const { service, jar, calls } = await setup(fetcher);
    const safe = {
      user: { ...session.user, issuer },
      accessExpiresAt: session.accessExpiresAt,
      sessionExpiresAt: session.sessionExpiresAt,
    };
    expect(await service.getSnapshot(jar)).toEqual({ status: 'authenticated', session: safe });
    expect(await service.restore(jar)).toEqual({ ok: true, data: safe });
    expect(await service.authenticate(jar)).toEqual({
      ok: true,
      data: {
        accessToken: session.accessToken,
        user: { ...session.user, issuer },
        upstreamUrl: config.upstreamUrl,
        timeoutMs: config.timeoutMs,
        origin: undefined,
        locale: 'en',
      },
    });
    expect(calls).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('expired native gateway sessions become anonymous without attempting a refresh endpoint', async () => {
    const fetcher = queueFetch();
    const { service, jar, calls } = await setup(fetcher, session.sessionExpiresAt);
    expect(await service.getSnapshot(jar)).toEqual({ status: 'anonymous' });
    expect(calls).toHaveLength(0);
    expect(await service.restore(jar)).toEqual({ ok: true, data: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].value).toBe('');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('a token expiring during snapshot reading cannot consume a refresh token or write its cookie', async () => {
    const fetcher = queueFetch();
    const { jar, calls } = makeJar();
    await createSessionCookie(config, () => now).write(jar, session);
    calls.length = 0;
    let time = now;
    let reads = 0;
    const readCookies = jar.getAll.bind(jar);
    jar.getAll = (name) => {
      if (++reads === 2) time = session.accessExpiresAt;
      return readCookies(name);
    };
    const service = createAuthService(configuration, {
      fetch: fetcher,
      clock: () => time,
      requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
    });
    expect(await service.getSnapshot(jar)).toEqual({ status: 'restoring' });
    expect(fetcher).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
  it.each([response(null, { status: 401 }), response({ ...user, id: '99' })])(
    'revoked or mismatched sessions clear only in a mutation-capable restore',
    async (value) => {
      const { service, jar, calls } = await setup(
        queueFetch(
          () => value.clone(),
          () => value.clone(),
          () => value.clone(),
        ),
      );
      expect(await service.getSnapshot(jar)).toEqual({ status: 'anonymous' });
      expect(await service.authenticate(jar)).toMatchObject({ ok: false });
      expect(calls).toHaveLength(0);
      expect(await service.restore(jar)).toEqual({ ok: true, data: null });
      expect(calls).toHaveLength(1);
    },
  );
  it.each([
    response(null, { status: 503 }),
    response(null, { status: 403 }),
    response({}),
    new Error('transport'),
  ])('preserves the sealed session on retryable or malformed backend responses', async (value) => {
    const fetcher = queueFetch(
      value instanceof Error ? value : () => value.clone(),
      value instanceof Error ? value : () => value.clone(),
    );
    const { service, jar, calls } = await setup(fetcher);
    expect(await service.getSnapshot(jar)).toMatchObject({ status: 'unavailable' });
    expect(await service.restore(jar)).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  });
  it('clears malformed cookies without sending them upstream', async () => {
    const fetcher = queueFetch();
    const { service } = await setup(fetcher);
    const { jar, calls } = makeJar([{ name: config.cookieName, value: 'tampered' }]);
    expect(await service.logout(jar)).toEqual({ ok: true, data: null });
    expect(calls[0].value).toBe('');
    expect(fetcher).not.toHaveBeenCalled();
  });
  it.each([200, 401])('logout HTTP%s clears the local cookie exactly once', async (status) => {
    const fetcher = queueFetch(response(null, { status }));
    const { service, jar, calls } = await setup(fetcher);
    expect(await service.logout(jar)).toEqual({ ok: true, data: null });
    expect(calls).toHaveLength(1);
    expect(calls[0].value).toBe('');
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
  it.each([
    response(null, { status: 503 }),
    response(null, { success: false, message: 'logout refused' }),
  ])('failed logout retains the original cookie and is never replayed', async (value) => {
    const fetcher = queueFetch(value);
    const { service, jar, calls } = await setup(fetcher);
    expect(await service.logout(jar)).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

it('keeps a new login active when a prior console request finishes refreshing afterward', async () => {
  const refreshStarted = Promise.withResolvers<void>();
  const refreshResponse = Promise.withResolvers<Response>();
  const fetcher = queueFetch(response(user));
  fetcher.mockImplementationOnce(() => {
    refreshStarted.resolve();
    return refreshResponse.promise;
  });
  const oldRequest = await setup(fetcher);
  const cookie = createSessionCookie(config, () => now);
  await cookie.write(oldRequest.jar, { ...session, accessExpiresAt: now - 1 });
  const browser = makeJar(oldRequest.jar.getAll(config.cookieName));
  oldRequest.calls.length = 0;
  const consoleRead = oldRequest.service.authenticate(oldRequest.jar);
  await refreshStarted.promise;

  const nextUser = { id: '8', username: 'new-login' };
  const nextSession = bundle({
    user: nextUser,
    session: { sid: 'new-session', expires_at: session.sessionExpiresAt / 1000 },
  });
  nextSession.headers.set('set-cookie', 'new_api_refresh=new-session.secret; HttpOnly');
  const login = await setup(
    queueFetch(
      response(gatewayStatus),
      response({ enabled: false }),
      nextSession,
      response(nextUser),
    ),
  );
  expect(
    await login.service.login({ username: 'new-login', password: 'password' }, browser.jar),
  ).toMatchObject({
    ok: true,
    data: { user: { id: '8' } },
  });
  refreshResponse.resolve(bundle({ access_token: 'fresh.old.signature' }));
  expect(await consoleRead).toMatchObject({
    ok: true,
    data: { accessToken: 'fresh.old.signature', user: { id: '7' } },
  });
  expect(oldRequest.calls).toHaveLength(1);
  for (const { name, value, options } of oldRequest.calls) browser.jar.set(name, value, options);
  expect(await cookie.read(browser.jar)).toMatchObject({
    ok: true,
    data: { sid: 'new-session', user: { id: '8' } },
  });
  expect(await cookie.read(oldRequest.jar)).toMatchObject({
    ok: true,
    data: { accessToken: 'fresh.old.signature' },
  });
});

it('a malformed native gateway 401 cannot clear an otherwise valid sealed session', async () => {
  const { service, jar, calls } = await setup(
    queueFetch(malformedNative401Response, malformedNative401Response),
  );
  expect(await service.restore(jar)).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(await service.logout(jar)).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(calls).toHaveLength(0);
});

function malformedNative401Response() {
  return new Response(JSON.stringify({ success: false, data: null }), {
    status: 401,
    headers: { 'content-type': 'application/json' },
  });
}

it.each([undefined, 'ignored-issuer'])(
  'derives identity from the configured gateway instead of an upstream issuer field %s',
  async (issuerValue) => {
    const { service, jar, calls } = await setup(
      queueFetch(response({ ...user, issuer: issuerValue })),
    );
    expect(await service.authenticate(jar)).toMatchObject({
      ok: true,
      data: { user: { issuer: config.upstreamUrl } },
    });
    expect(calls).toHaveLength(0);
  },
);

it('a verified issuer mismatch invalidates the sealed scope even when the user ID is unchanged', async () => {
  const mismatch = { ...user, issuer: '018ff0de-cfea-40f0-9000-000000000009' };
  const { service, jar, calls } = await setup(
    queueFetch(response(mismatch), response(mismatch), response(mismatch)),
  );
  await createSessionCookie(config, () => now).write(jar, {
    ...session,
    user: { ...session.user, issuer: 'https://other-gateway.example' },
  });
  calls.length = 0;
  expect(await service.authenticate(jar)).toEqual({
    ok: false,
    error: { kind: 'session-changed' },
  });
  expect(await service.getSnapshot(jar)).toEqual({ status: 'anonymous' });
  expect(calls).toHaveLength(0);
  expect(await service.restore(jar)).toEqual({ ok: true, data: null });
  expect(calls).toHaveLength(1);
  expect(calls[0].value).toBe('');
});
