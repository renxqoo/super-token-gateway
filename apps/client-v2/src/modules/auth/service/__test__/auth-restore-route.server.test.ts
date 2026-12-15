import { afterEach, beforeEach, expect, test, vi } from 'vitest';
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
  user,
} from '../../testing/auth-fixtures.server';

const mocks = vi.hoisted(() => ({
  cookies: vi.fn(),
}));

vi.mock('next/headers', () => ({ cookies: mocks.cookies }));

import { restoreAuthSessionResponse as POST } from '../../server';

beforeEach(() => {
  vi.clearAllMocks();
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function createRequest({
  origin = environment.ONEASTER_APP_ORIGIN,
  search = '',
  cookie,
  signal,
  locale = 'en',
}: {
  origin?: string | null;
  search?: string;
  cookie?: string;
  signal?: AbortSignal;
  locale?: string;
} = {}) {
  const value = new Request(`${environment.ONEASTER_APP_ORIGIN}/api/auth/restore${search}`, {
    method: 'POST',
    signal,
  });
  Object.defineProperty(value, 'headers', {
    value: new Headers({
      'x-oneaster-client-ip': '203.0.113.7',
      'accept-language': locale,
      ...(origin === null ? {} : { origin }),
      ...(cookie === undefined ? {} : { cookie }),
    }),
  });
  return value;
}

test('same-origin restore refreshes an expired access token via Route Handler without leaking credentials', async () => {
  const configuration = readAuthConfig(environment);
  if (!configuration.ok) throw new Error('Invalid test configuration');
  const { jar, calls } = makeJar();
  await createSessionCookie(configuration.data, () => now).write(jar, {
    ...session,
    accessExpiresAt: now - 1000,
  });
  calls.length = 0;
  mocks.cookies.mockResolvedValue(jar);
  const renewed = bundle({ access_token: 'fresh.jwt.token' });
  const fetcher = queueFetch(renewed, response(user));
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(createRequest(), { clock: () => now });
  expect(result.status).toBe(200);
  expect(result.headers.get('cache-control')).toBe('private, no-store');
  expect(result.headers.get('vary')).toBe('Cookie');
  expect(result.headers.get('x-content-type-options')).toBe('nosniff');
  expect(result.headers.get('x-oneaster-server-time')).toBe(String(now));
  const payload = await result.json();
  expect(payload).toEqual({
    ok: true,
    data: {
      user: { ...session.user, issuer },
      accessExpiresAt: now + 900_000,
      sessionExpiresAt: session.sessionExpiresAt,
    },
  });
  expect(JSON.stringify(payload)).not.toContain('fresh.jwt.token');
  expect(calls).toHaveLength(1);
  expect(calls[0].name).toMatch(new RegExp(`^${configuration.data.cookieName}-refresh-`));
});

test('empty jar returns anonymous null session without upstream calls', async () => {
  const { jar } = makeJar();
  mocks.cookies.mockResolvedValue(jar);
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(createRequest(), { clock: () => now });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ ok: true, data: null });
  expect(fetcher).not.toHaveBeenCalled();
});

test.each([null, 'https://attacker.test', 'null', ''])(
  'missing or foreign origin %s is rejected before reading cookies or calling upstream',
  async (origin) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(createRequest({ origin }), { clock: () => now });
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ ok: false, error: { kind: 'forbidden' } });
    expect(mocks.cookies).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('query parameters and aborted signals are rejected before upstream calls', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const invalidQuery = await POST(createRequest({ search: '?x=1' }), { clock: () => now });
  expect(invalidQuery.status).toBe(400);
  expect(await invalidQuery.json()).toEqual({ ok: false, error: { kind: 'validation' } });
  const controller = new AbortController();
  controller.abort();
  const aborted = await POST(createRequest({ signal: controller.signal }), { clock: () => now });
  expect(aborted.status).toBe(502);
  expect(await aborted.json()).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fetcher).not.toHaveBeenCalled();
});

test('invalid configuration logs diagnostics server-side and returns safe configuration error', async () => {
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.stubEnv('ONEASTER_SESSION_KEYS', 'invalid');
  const result = await POST(createRequest(), { clock: () => now });
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({ ok: false, error: { kind: 'configuration' } });
  expect(log).toHaveBeenCalledExactlyOnceWith('Invalid OneAster authentication configuration', {
    fields: ['ONEASTER_SESSION_KEYS'],
  });
});

test('duplicate raw session cookies clear the session instead of accepting either cookie', async () => {
  const configuration = readAuthConfig(environment);
  if (!configuration.ok) throw new Error('Invalid test configuration');
  const name = configuration.data.cookieName;
  const { jar, calls } = makeJar([{ name, value: 'first' }]);
  mocks.cookies.mockResolvedValue(jar);
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const result = await POST(createRequest({ cookie: `${name}=first; ${name}=second` }), {
    clock: () => now,
  });
  expect(result.status).toBe(200);
  expect(await result.json()).toEqual({ ok: true, data: null });
  expect(calls).toHaveLength(1);
  expect(calls[0].value).toBe('');
  expect(fetcher).not.toHaveBeenCalled();
});

test('upstream failures map to safe HTTP statuses and omit raw upstream messages', async () => {
  const configuration = readAuthConfig(environment);
  if (!configuration.ok) throw new Error('Invalid test configuration');
  const { jar } = makeJar();
  await createSessionCookie(configuration.data, () => now).write(jar, session);
  mocks.cookies.mockResolvedValue(jar);
  vi.stubGlobal(
    'fetch',
    queueFetch(
      new Response(JSON.stringify({ success: false, message: 'slow down' }), {
        status: 429,
        headers: { 'content-type': 'application/json', 'retry-after': '30' },
      }),
      response(null, { status: 503 }),
      new Response(JSON.stringify({ success: false, message: 'private detail' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      }),
    ),
  );
  const rateLimited = await POST(createRequest(), { clock: () => now });
  expect(rateLimited.status).toBe(429);
  expect(await rateLimited.json()).toEqual({
    ok: false,
    error: { kind: 'rate-limited', retryAfterSeconds: 30 },
  });
  const unavailable = await POST(createRequest(), { clock: () => now });
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ ok: false, error: { kind: 'network' } });
  const business = await POST(createRequest(), { clock: () => now });
  expect(business.status).toBe(502);
  expect(await business.json()).toEqual({ ok: false, error: { kind: 'business' } });
});

test('cookie adapter failures return safe network errors', async () => {
  const sentinel = new Error('next request context required');
  mocks.cookies.mockRejectedValueOnce(sentinel);
  const unavailable = await POST(createRequest(), { clock: () => now });
  expect(unavailable.status).toBe(503);
  expect(await unavailable.json()).toEqual({ ok: false, error: { kind: 'network' } });
  mocks.cookies.mockResolvedValueOnce({
    getAll: () => {
      throw new Error('secret cookie failure');
    },
    set: vi.fn(),
  });
  const result = await POST(createRequest(), { clock: () => now });
  expect(result.status).toBe(503);
  expect(await result.json()).toEqual({ ok: false, error: { kind: 'network' } });
});

test.each([
  { locale: 'ja', status: 503 },
  { locale: 'ar', status: 429 },
  { locale: 'zh-TW', status: 401 },
])(
  'rotated credentials survive an inconclusive profile HTTP $status and preserve $locale',
  async ({ locale, status }) => {
    const configuration = readAuthConfig(environment);
    if (!configuration.ok) throw new Error('Invalid test configuration');
    const { jar, calls } = makeJar();
    const cookie = createSessionCookie(configuration.data, () => now);
    await cookie.write(jar, { ...session, accessExpiresAt: now - 1 });
    calls.length = 0;
    mocks.cookies.mockResolvedValue(jar);
    const fetcher = queueFetch(
      bundle({ access_token: 'rotated.jwt.signature' }),
      new Response('unavailable', { status }),
      response(user),
    );
    vi.stubGlobal('fetch', fetcher);
    const first = await POST(createRequest({ locale }), { clock: () => now });
    expect(first.ok).toBe(false);
    expect(await first.json()).toMatchObject({ ok: false });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      name: expect.stringMatching(`^${configuration.data.cookieName}-refresh-`),
      options: { httpOnly: true },
    });
    expect(calls[0].value).not.toBe('');
    const second = await POST(createRequest({ locale }), { clock: () => now + 120_000 });
    expect(second.status).toBe(200);
    expect(await second.json()).toMatchObject({ ok: true, data: { user: session.user } });
    const requests = fetcher.mock.calls.map(([input, init]) => ({
      path: new URL(input instanceof Request ? input.url : input).pathname,
      headers: new Headers(init?.headers),
    }));
    expect(requests.map(({ path }) => path)).toEqual([
      '/api/user/auth/refresh',
      '/api/user/self',
      '/api/user/self',
    ]);
    expect(requests.map(({ headers }) => headers.get('Accept-Language'))).toEqual([
      locale,
      locale,
      locale,
    ]);
    expect(requests[2].headers.get('Authorization')).toBe('Bearer rotated.jwt.signature');
  },
);

test.each([0, 1_000])(
  'regression: a profile returned %i ms after session expiry clears the session',
  async (elapsed) => {
    const configuration = readAuthConfig(environment);
    if (!configuration.ok) throw new Error('Invalid test configuration');
    const expiry = now + 2_000;
    let time = now;
    const { jar, calls } = makeJar();
    await createSessionCookie(configuration.data, () => time).write(jar, {
      ...session,
      accessExpiresAt: expiry,
      sessionExpiresAt: expiry,
    });
    calls.length = 0;
    mocks.cookies.mockResolvedValue(jar);
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() => {
      time = expiry + elapsed;
      return Promise.resolve(response(user));
    });
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(createRequest(), { clock: () => time });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.status).toBe(200);
    expect(await result.json()).toEqual({ ok: true, data: null });
    expect(calls).toMatchObject([{ name: configuration.data.cookieName, value: '' }]);
  },
);

test.each([1, 500])(
  'regression: access that expires %i ms into profile verification renews instead of clearing the session',
  async (remaining) => {
    const configuration = readAuthConfig(environment);
    if (!configuration.ok) throw new Error('Invalid test configuration');
    const { jar, calls } = makeJar();
    let time = now;
    await createSessionCookie(configuration.data, () => time).write(jar, {
      ...session,
      accessExpiresAt: now + remaining,
    });
    calls.length = 0;
    mocks.cookies.mockResolvedValue(jar);
    const fetcher = queueFetch(
      () => {
        time += remaining;
        return response(null, { status: 401, code: 'AUTH_TOKEN_EXPIRED' });
      },
      bundle(),
      response(user),
    );
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(createRequest(), { clock: () => time });
    expect(result.status).toBe(200);
    expect(await result.json()).toMatchObject({ ok: true, data: { user: session.user } });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      new URL(`/api/user/self`, issuer),
      new URL(`/api/user/auth/refresh`, issuer),
      new URL(`/api/user/self`, issuer),
    ]);
    expect(calls).toHaveLength(1);
    expect(calls[0].name).toMatch(/-refresh-/);
    expect(calls[0].value).not.toBe('');
  },
);

test.each([
  { code: 'AUTH_REFRESH_RACE', status: 409, kind: 'network' },
  { code: 'AUTH_SESSION_MISMATCH', status: 200, kind: null },
])(
  'regression: the restore route distinguishes $code from other gateway outcomes',
  async ({ code, status, kind }) => {
    const configuration = readAuthConfig(environment);
    if (!configuration.ok) throw new Error('Invalid test configuration');
    const { jar, calls } = makeJar();
    await createSessionCookie(configuration.data, () => now).write(jar, {
      ...session,
      accessExpiresAt: now - 1,
    });
    calls.length = 0;
    mocks.cookies.mockResolvedValue(jar);
    const fetcher = queueFetch(response(null, { status: 409, code }));
    vi.stubGlobal('fetch', fetcher);
    const result = await POST(createRequest(), { clock: () => now });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.status).toBe(status);
    if (kind) {
      expect(await result.json()).toEqual({
        ok: false,
        error: { kind, upstreamCode: code, httpStatus: 409 },
      });
      expect(calls).toHaveLength(0);
    } else {
      expect(await result.json()).toEqual({ ok: true, data: null });
      expect(calls).toMatchObject([{ name: configuration.data.cookieName, value: '' }]);
    }
  },
);
