import { describe, expect, it, vi } from 'vitest';
import { createAuthRequest } from '../create-auth-request.server';
import {
  environment,
  fetchUrl,
  now,
  queueFetch,
  response,
  session,
} from '../../testing/auth-fixtures.server';

function requestWith(fetcher: typeof fetch, changes: { timeoutMs?: number } = {}) {
  return createAuthRequest(
    {
      upstreamUrl: environment.ONEASTER_API_ORIGIN,
      timeoutMs: changes.timeoutMs ?? 10_000,
      clientIp: '203.0.113.7',
    },
    fetcher,
    () => now,
  );
}

describe('bounded upstream authentication requests', () => {
  it.each([
    ['status', '/api/status'],
    ['login', '/api/user/login'],
    ['register', '/api/user/register'],
    ['self', '/api/user/self'],
    ['logout', '/api/user/auth/logout'],
  ] as const)('uses one native gateway origin and trusted IP for %s', async (endpoint, path) => {
    const fetcher = queueFetch(response());
    await requestWith(fetcher)({ endpoint });
    expect(fetchUrl(fetcher.mock.calls[0][0])).toBe(`${environment.ONEASTER_API_ORIGIN}${path}`);
    const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
    expect(headers.get('x-forwarded-for')).toBe('203.0.113.7');
    expect(headers.get('x-real-ip')).toBe('203.0.113.7');
    expect(headers.has('x-oneaster-login-proxy-token')).toBe(false);
    expect(headers.has('x-oneaster-client-ip')).toBe(false);
    expect(headers.has('origin')).toBe(false);
  });
  it('uses fixed endpoints, trusted headers and explicit credential boundaries', async () => {
    const fetcher = queueFetch(response({}), response({}), response({}));
    const request = requestWith(fetcher);
    await request({ endpoint: 'self', session });
    const [[url, init]] = fetcher.mock.calls;
    expect(fetchUrl(url)).toBe(`${environment.ONEASTER_API_ORIGIN}/api/user/self`);
    expect(init).toMatchObject({ cache: 'no-store', redirect: 'manual', method: 'GET' });
    expect(
      Object.fromEntries(
        [...new Headers(init?.headers)].map(([key, value]) => [key.toLowerCase(), value]),
      ),
    ).toEqual({
      accept: 'application/json',
      'content-type': 'application/json',
      authorization: 'Bearer header.payload.signature',
      'x-forwarded-for': '203.0.113.7',
      'x-real-ip': '203.0.113.7',
    });
    await request({ endpoint: 'logout', session });
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('authorization')).toBe(
      'Bearer header.payload.signature',
    );
    expect(new Headers(fetcher.mock.calls[1][1]?.headers).get('cookie')).toBe(
      'new_api_refresh=sid.secret',
    );
    await request({ endpoint: 'login', body: { password: 'preserved ' } });
    expect(fetchUrl(fetcher.mock.calls[2][0])).toBe(
      `${environment.ONEASTER_API_ORIGIN}/api/user/login`,
    );
    expect(fetcher.mock.calls[2][1]?.body).toBe('{"password":"preserved "}');
  });
  it.each([
    [401, 'unauthenticated'],
    [403, 'forbidden'],
    [429, 'rate-limited'],
    [500, 'network'],
    [400, 'business'],
    [200, 'business'],
  ] as const)('maps HTTP %s and business failure without replay', async (http, kind) => {
    const fetcher = queueFetch(
      response(null, {
        status: http,
        success: false,
        message: `\u0000${'a'.repeat(1100)}`,
        headers: { 'retry-after': '7' },
      }),
    );
    expect(await requestWith(fetcher)({ endpoint: 'login' })).toMatchObject({
      ok: false,
      error: {
        kind,
        ...(http === 500 ? {} : { message: 'a'.repeat(1024) }),
        ...(http === 429 ? { retryAfterSeconds: 7 } : {}),
      },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    if (http === 500)
      expect(
        await requestWith(
          queueFetch(response(null, { status: 500, message: 'private database credentials' })),
        )({ endpoint: 'status' }),
      ).toEqual({ ok: false, error: { kind: 'network' } });
  });
  it('maps native gateway conflicts and HTTP date retry intervals', async () => {
    expect(
      await requestWith(
        queueFetch(response(null, { status: 409, code: 'conflict', success: false })),
      )({ endpoint: 'logout', session }),
    ).toMatchObject({
      ok: false,
      error: { kind: 'business' },
    });
    for (const [value, expected] of [
      [new Date(now + 5000).toUTCString(), 5],
      ['no-date', undefined],
      ['999999999', 86400],
      ['', undefined],
    ] as const) {
      expect(
        await requestWith(
          queueFetch(response(null, { status: 429, headers: { 'retry-after': value } })),
        )({ endpoint: 'status' }),
      ).toMatchObject({
        ok: false,
        error: {
          kind: 'rate-limited',
          ...(expected === undefined ? {} : { retryAfterSeconds: expected }),
        },
      });
    }
  });
  it('preserves an empty upstream 429 and its retry deadline', async () => {
    const fetcher = queueFetch(
      new Response(null, { status: 429, headers: { 'retry-after': '1200' } }),
    );
    expect(await requestWith(fetcher)({ endpoint: 'login' })).toEqual({
      ok: false,
      error: { kind: 'rate-limited', retryAfterSeconds: 1200 },
    });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(['', '{', '<html>Too many requests</html>'])(
    'preserves HTTP 429 when its response body is not a valid envelope: %s',
    async (body) => {
      const fetcher = queueFetch(
        new Response(body, {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '30' },
        }),
      );
      expect(await requestWith(fetcher)({ endpoint: 'self', session })).toEqual({
        ok: false,
        error: { kind: 'rate-limited', retryAfterSeconds: 30 },
      });
    },
  );
  it.each(['disconnect', 'cancellation failure'] as const)(
    'preserves HTTP429 and Retry-After when its body has a %s',
    async (failure) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          if (failure === 'disconnect') controller.error(new Error('private socket failure'));
        },
        cancel() {
          throw new Error('private cancellation failure');
        },
      });
      const fetcher = queueFetch(
        new Response(stream, {
          status: 429,
          headers: {
            'content-type': 'application/json',
            'retry-after': '60',
            ...(failure === 'cancellation failure' ? { 'content-length': '262145' } : {}),
          },
        }),
      );
      expect(await requestWith(fetcher)({ endpoint: 'login' })).toEqual({
        ok: false,
        error: { kind: 'rate-limited', retryAfterSeconds: 60 },
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
    },
  );
  it('preserves HTTP429 and Retry-After when its body times out and releases its reader', async () => {
    vi.useFakeTimers();
    let signal: AbortSignal | null | undefined;
    let reader!: ReadableStreamDefaultController<Uint8Array>;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        reader = controller;
        controller.enqueue(new TextEncoder().encode('{"success":'));
      },
    });
    const abort = () => reader.error(signal?.reason);
    const fetcher = vi.fn<typeof fetch>((_url, init) => {
      signal = init?.signal;
      signal?.addEventListener('abort', abort, { once: true });
      return Promise.resolve(
        new Response(stream, {
          status: 429,
          headers: { 'content-type': 'application/json', 'retry-after': '60' },
        }),
      );
    });
    const result = requestWith(fetcher, { timeoutMs: 50 })({ endpoint: 'login' });
    await vi.advanceTimersByTimeAsync(50);
    expect(await result).toEqual({
      ok: false,
      error: { kind: 'rate-limited', retryAfterSeconds: 60 },
    });
    expect(signal?.aborted).toBe(true);
    expect(stream.locked).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });
  it.each(['AUTH_SESSION_MISMATCH', 'AUTH_REFRESH_RACE'])(
    'keeps HTTP429 authoritative over body code %s without replay',
    async (code) => {
      const fetcher = queueFetch(
        response(null, {
          status: 429,
          code,
          message: '\u0000Wait before retrying',
          headers: { 'retry-after': '60' },
        }),
      );
      expect(await requestWith(fetcher)({ endpoint: 'self', session })).toEqual({
        ok: false,
        error: {
          kind: 'rate-limited',
          message: 'Wait before retrying',
          retryAfterSeconds: 60,
        },
      });
      expect(fetcher).toHaveBeenCalledOnce();
    },
  );
  it.each([
    [4000, 1],
    [6000, 0],
  ])(
    'calculates a dated Retry-After after the body fails %sms after its headers arrive',
    async (elapsed, remainingSeconds) => {
      let currentTime = now;
      const stream = new ReadableStream<Uint8Array>(
        {
          pull(controller) {
            currentTime += elapsed;
            controller.error(new Error('private socket failure'));
          },
        },
        { highWaterMark: 0 },
      );
      const request = createAuthRequest(
        {
          upstreamUrl: environment.ONEASTER_API_ORIGIN,
          timeoutMs: 10_000,
          clientIp: '203.0.113.7',
        },
        queueFetch(
          new Response(stream, {
            status: 429,
            headers: {
              'content-type': 'application/json',
              'retry-after': new Date(now + 5000).toUTCString(),
            },
          }),
        ),
        () => currentTime,
      );
      expect(await request({ endpoint: 'login' })).toEqual({
        ok: false,
        error: { kind: 'rate-limited', retryAfterSeconds: remainingSeconds },
      });
    },
  );
  it.each([401, 403, 500])(
    'keeps HTTP%s body transport failures as network errors',
    async (http) => {
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(new Error('private socket failure'));
        },
      });
      const fetcher = queueFetch(
        new Response(stream, { status: http, headers: { 'content-type': 'application/json' } }),
      );
      expect(await requestWith(fetcher)({ endpoint: 'self', session })).toEqual({
        ok: false,
        error: { kind: 'network' },
      });
      expect(fetcher).toHaveBeenCalledOnce();
      expect(stream.locked).toBe(false);
    },
  );
  it.each([
    () => new Response('', { status: 302 }),
    () =>
      new Response('upstream proxy', { status: 401, headers: { 'content-type': 'text/plain' } }),
    () => new Response(null, { status: 401, headers: { 'content-type': 'application/json' } }),
    () => response(null, { status: 401, success: true }),
    () => new Response('no-json', { headers: { 'content-type': 'text/plain' } }),
    () => new Response('{', { headers: { 'content-type': 'application/json' } }),
    () => new Response('[]', { headers: { 'content-type': 'application/json' } }),
    () => new Response('{}', { headers: { 'content-type': 'application/json' } }),
    () => new Response(null, { headers: { 'content-type': 'application/json' } }),
    () =>
      new Response('{}', {
        headers: { 'content-type': 'application/json', 'content-length': '262145' },
      }),
    () => response({ payload: 'a'.repeat(262145) }),
    () => new Response(new Uint8Array([255]), { headers: { 'content-type': 'application/json' } }),
  ])('rejects redirect, malformed and oversized responses', async (make) => {
    expect(await requestWith(queueFetch(make))({ endpoint: 'status' })).toMatchObject({
      ok: false,
      error: { kind: 'invalid-response' },
    });
  });
  it('distinguishes transport failure and cancels a timed-out request', async () => {
    expect(
      await requestWith(queueFetch(new Error('private detail')))({ endpoint: 'status' }),
    ).toEqual({ ok: false, error: { kind: 'network' } });
    const fetcher = vi.fn<typeof fetch>(rejectWhenAborted);
    expect(await requestWith(fetcher, { timeoutMs: 1 })({ endpoint: 'status' })).toEqual({
      ok: false,
      error: { kind: 'timeout' },
    });
  });
});

function rejectWhenAborted(
  _url: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  return new Promise((_resolve, reject) => {
    init?.signal?.addEventListener(
      'abort',
      () => {
        reject(new Error('aborted'));
      },
      { once: true },
    );
  });
}

it.each([
  { success: false, data: null },
  { success: false, data: null, error: null },
  {
    success: false,
    data: {},
    error: { code: 'sign_in_required', message: 'Please sign in', type: 'oneaster_error' },
  },
  {
    success: false,
    data: null,
    error: { code: 401, message: 'Please sign in', type: 'oneaster_error' },
  },
  {
    success: false,
    data: null,
    error: { code: 'bad code', message: 'Please sign in', type: 'oneaster_error' },
  },
  {
    success: false,
    data: null,
    error: { code: 'sign_in_required', message: null, type: 'oneaster_error' },
  },
  {
    success: false,
    data: null,
    error: { code: 'sign_in_required', message: '', type: 'oneaster_error' },
  },
  { success: false, data: null, error: { code: 'sign_in_required', message: 'Please sign in' } },
])(
  'a malformed native gateway 401 envelope is not treated as terminal authentication failure: %j',
  async (body) => {
    const fetcher = queueFetch(
      new Response(JSON.stringify(body), {
        status: 401,
        headers: { 'content-type': 'application/json' },
      }),
    );
    expect(await requestWith(fetcher)({ endpoint: 'self', session })).toEqual({
      ok: false,
      error: { kind: 'invalid-response' },
    });
  },
);
