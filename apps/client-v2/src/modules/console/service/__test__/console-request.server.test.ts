import { afterEach, expect, test, vi } from 'vitest';
import { createConsoleRequest, readLimitedBody } from '../create-console-request.server';
import type { ConsoleRequestInput } from '../console-contract';

const access = {
  accessToken: 'private-test-access',
  upstreamUrl: 'https://api.example',
  timeoutMs: 100,
};
afterEach(() => vi.useRealTimers());

test('console request uses bearer auth and exact /api/v1 path without caching or redirects', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ items: [] }));
  const result = await createConsoleRequest(
    access,
    fetcher,
  )({ path: '/api/v1/models', query: { search: 'a/b & c', limit: '20' } });
  expect(result).toEqual({ ok: true, data: { items: [] } });
  const [call] = fetcher.mock.calls;
  const [url, options] = call;
  if (!(url instanceof URL)) throw new Error('Expected fixed API URL');
  expect(url.href).toBe('https://api.example/api/v1/models?search=a%2Fb+%26+c&limit=20');
  expect(options).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    redirect: 'manual',
    headers: { Authorization: 'Bearer private-test-access' },
  });
  expect(JSON.stringify(options)).not.toContain('Cookie');
});

test('console request forwards the current page language', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({}));
  await createConsoleRequest({ ...access, locale: 'ar' }, fetcher)({ path: '/api/v1/auth/me' });
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('ar');
});

test.each([
  '/admin/v1/users',
  '/core/internal/v1/keys',
  '/v1/chat/completions',
  '/api/v1/keys/1/../admin',
  'https://evil.example/api/v1/auth/me',
])('request rejects untrusted path %s before fetch', async (path) => {
  const fetcher = vi.fn<typeof fetch>();
  const input: ConsoleRequestInput = { path: '/api/v1/auth/me' };
  Object.assign(input, { path });
  expect(await createConsoleRequest(access, fetcher)(input)).toEqual({
    ok: false,
    error: { kind: 'forbidden' },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('mutation serializes JSON body and forwards Idempotency-Key', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json({ id: 'k1' })));
  const request = createConsoleRequest(access, fetcher);
  expect(
    await request({
      path: '/api/v1/billing-accounts/ba-1/api-keys',
      method: 'POST',
      idempotencyKey: 'idem-1',
      body: { name: 'Project', models: ['test/model'] },
    }),
  ).toEqual({ ok: true, data: { id: 'k1' } });
  expect(fetcher.mock.calls[0][1]?.body).toBe('{"name":"Project","models":["test/model"]}');
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('idempotency-key')).toBe('idem-1');
});

test.each([
  [401, 'unauthenticated'],
  [403, 'forbidden'],
  [409, 'business'],
  [413, 'business'],
  [503, 'network'],
] as const)(
  'console error %s keeps HTTP classification without leaking a 5xx body',
  async (status, kind) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ error: { code: 'failed', message: 'Public failure' } }, { status }),
      );
    const result = await createConsoleRequest(access, fetcher)({ path: '/api/v1/auth/me' });
    expect(result).toMatchObject({ ok: false, error: { kind, httpStatus: status } });
    if (!result.ok) expect(result.error.message).toBe(status >= 500 ? undefined : 'Public failure');
  },
);

test('302 redirect fails closed as invalid-response', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(
      new Response(null, { status: 302, headers: { Location: 'https://evil.example' } }),
    );
  expect(await createConsoleRequest(access, fetcher)({ path: '/api/v1/auth/me' })).toEqual({
    ok: false,
    error: { kind: 'invalid-response' },
  });
});

test('429 body retains rate limit and Retry-After', async () => {
  const response = new Response('{', {
    status: 429,
    headers: { 'Content-Type': 'application/json', 'Retry-After': '60' },
  });
  expect(
    await createConsoleRequest(
      access,
      vi.fn<typeof fetch>().mockResolvedValue(response),
    )({ path: '/api/v1/auth/me' }),
  ).toMatchObject({ ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 60 } });
});

test('timeout aborts the actual fetch signal and clears its timer', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>(
    (_url, options) =>
      new Promise((_resolve, reject) => {
        options?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      }),
  );
  const pending = createConsoleRequest(access, fetcher)({ path: '/api/v1/auth/me' });
  await vi.advanceTimersByTimeAsync(99);
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(1);
  expect(await pending).toEqual({ ok: false, error: { kind: 'timeout' } });
  expect(vi.getTimerCount()).toBe(0);
});

test('network failure is normalized without exposing exception text', async () => {
  expect(
    await createConsoleRequest(
      access,
      vi.fn<typeof fetch>().mockRejectedValue(new Error('private backend url')),
    )({ path: '/api/v1/auth/me' }),
  ).toEqual({ ok: false, error: { kind: 'network' } });
});

test('stream limit cancels a chunked response and releases its reader', async () => {
  const cancel = vi.fn();
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(5));
    },
    cancel,
  });
  const response = new Response(stream);
  expect(await readLimitedBody(response, 4)).toBeNull();
  expect(cancel).toHaveBeenCalledOnce();
  expect(response.body?.locked).toBe(false);
});

test.each([401, 403])(
  'HTTP %s retains identity classification despite missing or malformed bodies',
  async (status) => {
    const responses = [
      Response.json({ error: { code: 'denied' } }, { status }),
      new Response('{', { status, headers: { 'Content-Type': 'application/json' } }),
      new Response('html', { status, headers: { 'Content-Type': 'text/html' } }),
      new Response(null, { status }),
    ];
    for (const response of responses) {
      const result = await createConsoleRequest(
        access,
        vi.fn<typeof fetch>().mockResolvedValue(response),
      )({ path: '/api/v1/auth/me' });
      expect(result).toMatchObject({
        ok: false,
        error: { kind: status === 401 ? 'unauthenticated' : 'forbidden', httpStatus: status },
      });
    }
  },
);

test('cancelled console reads stop the upstream request and are not reported as timeouts', async () => {
  const controller = new AbortController();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(
    (_url, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('cancelled')), {
          once: true,
        });
      }),
  );
  const operation = createConsoleRequest(
    { ...access, signal: controller.signal },
    fetcher,
  )({ path: '/api/v1/auth/me' });
  controller.abort();
  expect(await operation).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
});

test('an already cancelled console read does not dispatch a business request', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = vi.fn<typeof fetch>();
  expect(
    await createConsoleRequest(
      access,
      fetcher,
    )({ path: '/api/v1/auth/me', signal: controller.signal }),
  ).toEqual({ ok: false, error: { kind: 'aborted' } });
  expect(fetcher).not.toHaveBeenCalled();
});
