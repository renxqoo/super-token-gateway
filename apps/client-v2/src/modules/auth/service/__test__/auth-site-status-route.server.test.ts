import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { readAuthSiteStatusResponse as GET } from '../../server';
import { environment, response, status } from '../../testing/auth-fixtures.server';

beforeEach(() => {
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function request(origin?: string, search = '', signal?: AbortSignal) {
  const value = new Request(`${environment.ONEASTER_APP_ORIGIN}/api/auth/site-status${search}`, {
    signal,
  });
  Object.defineProperty(value, 'headers', {
    value: new Headers({
      'x-oneaster-client-ip': '203.0.113.7',
      ...(origin === undefined ? {} : { origin }),
    }),
  });
  return value;
}

test.each([undefined, environment.ONEASTER_APP_ORIGIN])(
  'public GET projects only safe configuration without credentials and preserves actual origin %s',
  async (origin) => {
    vi.stubEnv('TURNSTILE_ENABLED', 'true');
    vi.stubEnv('TURNSTILE_SITE_KEY', 'public-key');
    vi.stubEnv('TURNSTILE_SECRET_KEY', 'private-secret');
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response({ ...status, token: 'private-token', secretKey: 'private-core-secret' }),
      );
    vi.stubGlobal('fetch', fetcher);
    const result = await GET(request(origin));
    expect(result.status).toBe(200);
    expect(result.headers.get('cache-control')).toBe('no-store');
    expect(result.headers.get('x-content-type-options')).toBe('nosniff');
    expect(result.headers.has('access-control-allow-origin')).toBe(false);
    expect(await result.json()).toEqual({
      ok: true,
      data: {
        registerEnabled: false,
        passwordRegisterEnabled: false,
        emailVerificationRequired: false,
        passwordLoginEnabled: true,
        turnstile: { siteKey: 'public-key' },
      },
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    expect(headers.get('origin')).toBe(origin ?? null);
    expect(headers.get('x-real-ip')).toBe('203.0.113.7');
    expect(headers.has('authorization')).toBe(false);
    expect(headers.has('cookie')).toBe(false);
  },
);

test.each(['https://attacker.test', 'null', ''])(
  'explicit origin %s is rejected before Core',
  async (origin) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    const result = await GET(request(origin));
    expect(result.status).toBe(403);
    expect(await result.json()).toEqual({ ok: false, error: { kind: 'forbidden' } });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(['?page=1', '?owner=7', '?secret=anything'])(
  'query parameters %s are rejected',
  async (search) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect((await GET(request(undefined, search))).status).toBe(400);
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('invalid client IP and invalid configuration are preserved without upstream access', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const noIp = new Request(`${environment.ONEASTER_APP_ORIGIN}/api/auth/site-status`);
  expect(await (await GET(noIp)).json()).toEqual({ ok: false, error: { kind: 'configuration' } });
  vi.stubEnv('ONEASTER_SESSION_KEYS', 'invalid');
  expect(await (await GET(request())).json()).toEqual({
    ok: false,
    error: { kind: 'configuration' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('invalid upstream JSON is a terminal safe failure without replay', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(response({ register_enabled: true }));
  vi.stubGlobal('fetch', fetcher);
  const result = await GET(request());
  expect(result.status).toBe(502);
  expect(await result.json()).toEqual({ ok: false, error: { kind: 'invalid-response' } });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('BFF cancellation reaches service, API and request and stops response-body reading', async () => {
  const caller = new AbortController();
  const cancelled = vi.fn();
  let signal: AbortSignal | null | undefined;
  const fetcher = vi.fn<typeof fetch>((_url, init) => {
    signal = init?.signal;
    return Promise.resolve(
      new Response(new ReadableStream({ cancel: cancelled }), {
        headers: { 'content-type': 'application/json' },
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const result = GET(request(undefined, '', caller.signal));
  await vi.waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  caller.abort();
  expect(await (await result).json()).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(signal?.aborted).toBe(true);
  expect(cancelled).toHaveBeenCalledOnce();
});

test('an already cancelled BFF request cannot start Core or disclose raw errors', async () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const caller = new AbortController();
  caller.abort();
  expect(await (await GET(request(undefined, '', caller.signal))).json()).toEqual({
    ok: false,
    error: { kind: 'aborted' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('business error feedback keeps its kind while private upstream message is not serialized', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(
      response(null, {
        success: false,
        message: 'private upstream detail',
      }),
    ),
  );
  const result = await GET(request());
  expect(await result.json()).toEqual({ ok: false, error: { kind: 'business' } });
});

test('cancellation during service configuration failure keeps the abandoned request silent', async () => {
  const caller = new AbortController();
  const input = new Request(`${environment.ONEASTER_APP_ORIGIN}/api/auth/site-status`, {
    signal: caller.signal,
  });
  const result = GET(input);
  caller.abort();
  expect(await (await result).json()).toEqual({ ok: false, error: { kind: 'aborted' } });
});
