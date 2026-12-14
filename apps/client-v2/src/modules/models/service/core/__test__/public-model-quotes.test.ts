import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelQuotes } from '../../../server';
const model = () => ({
  model_name: 'vendor/exact-model',
  enable_groups: ['default'],
  supported_endpoint_types: ['openai'],
  pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
  supplier_secret: 'private-provider-credential',
});
const reply = (items: unknown) =>
  Response.json({
    data: {
      items,
      total: Array.isArray(items) ? items.length : 0,
      page: 1,
      size: 100,
      group_ratio: { default: 1 },
    },
  });
const transport = () => vi.fn<typeof fetch>();
beforeEach(() => {
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example');
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('anonymous public pricing projects exact configured credits without private fields or invented limits', async () => {
  const fetcher = transport().mockResolvedValue(reply([model()]));
  vi.stubGlobal('fetch', fetcher);
  const result = await getPublicModelQuotes();
  expect(result).toEqual({
    status: 'available',
    quotes: [
      {
        id: 'vendor/exact-model',
        available: true,
        currency: 'CREDITS',
        microPerCredit: 10000,
        inputPricePerMillion: '1000000',
        outputPricePerMillion: '2000000',
      },
    ],
  });
  expect(fetcher.mock.calls[0][0]).toEqual(
    new URL('https://core.example/oneaster/v1/model-catalog?page=1&size=100'),
  );
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    credentials: 'omit',
    redirect: 'manual',
    cache: 'no-store',
    headers: { Accept: 'application/json' },
  });
  expect(JSON.stringify(result)).not.toContain('private');
});
test('empty catalog differs from failed transport', async () => {
  const fetcher = transport().mockResolvedValue(reply([]));
  vi.stubGlobal('fetch', fetcher);
  expect(await getPublicModelQuotes()).toEqual({ status: 'available', quotes: [] });
  fetcher.mockRejectedValue(new Error('private'));
  expect(await getPublicModelQuotes()).toEqual({ status: 'unavailable', reason: 'unavailable' });
});
test('public catalog exposes Claude base rates when native billing separately prices cache tokens', async () => {
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      reply([
        {
          ...model(),
          model_name: 'claude-sonnet-5-5',
          pricing: {
            mode: 'tiered_expr',
            billing_expr: 'tier("standard", p * 2 + c * 10 + cr * 0.1 + cc * 2.5 + cc1h * 4)',
          },
        },
      ]),
    ),
  );
  expect(await getPublicModelQuotes()).toEqual({
    status: 'available',
    quotes: [
      {
        id: 'claude-sonnet-5-5',
        available: true,
        currency: 'CREDITS',
        microPerCredit: 10000,
        inputPricePerMillion: '2000000',
        outputPricePerMillion: '10000000',
      },
    ],
  });
});
test.each([
  undefined,
  'https://user:secret@core.example',
  'https://core.example?q=1',
  'https://core.example#fragment',
  'http://public.example',
  'ftp://localhost',
  'not-url',
])(
  'invalid public API Origin %s does not issue a request or use auth configuration',
  async (origin) => {
    vi.stubEnv('ONEASTER_API_ORIGIN', origin);
    const fetcher = transport();
    vi.stubGlobal('fetch', fetcher);
    expect(await getPublicModelQuotes()).toEqual({
      status: 'unavailable',
      reason: 'configuration',
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each(['http://127.0.0.1:8081', 'http://localhost:8081', 'http://[::1]:8081'])(
  'loopback Origin %s supports real local Core without cookies or session keys',
  async (origin) => {
    vi.stubEnv('ONEASTER_API_ORIGIN', origin);
    const fetcher = transport().mockResolvedValue(reply([model()]));
    vi.stubGlobal('fetch', fetcher);
    expect(await getPublicModelQuotes()).toMatchObject({ status: 'available' });
    expect(fetcher.mock.calls[0][0]).toEqual(
      new URL(`${origin}/oneaster/v1/model-catalog?page=1&size=100`),
    );
  },
);

test.each([
  () => reply([model(), model()]),
  () => Response.json({ success: false, data: [model()] }),
  () => reply({}),
  () => new Response('{broken', { headers: { 'Content-Type': 'application/json' } }),
  () => new Response(new Uint8Array([255]), { headers: { 'Content-Type': 'application/json' } }),
  () =>
    new Response('{}', {
      headers: { 'Content-Type': 'application/json', 'Content-Length': '2097153' },
    }),
  () =>
    new Response('{}', { headers: { 'Content-Type': 'application/json', 'Content-Length': '-1' } }),
  () => new Response('private body'),
])('untrustworthy response %# remains unavailable rather than an empty catalog', async (make) => {
  vi.stubGlobal('fetch', transport().mockResolvedValue(make()));
  expect(await getPublicModelQuotes()).toEqual({
    status: 'unavailable',
    reason: 'invalid-response',
  });
});

test.each([301, 401, 404, 429, 503])(
  'HTTP%d cannot trigger redirects, demo data or raw error passthrough',
  async (status) => {
    vi.stubGlobal(
      'fetch',
      transport().mockResolvedValue(
        new Response('private secret', {
          status,
          headers: { Location: 'https://attacker.example' },
        }),
      ),
    );
    expect(await getPublicModelQuotes()).toEqual({ status: 'unavailable', reason: 'unavailable' });
  },
);

test('the actual response byte limit cancels an oversized stream', async () => {
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(2097153));
          },
          cancel,
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
  expect(await getPublicModelQuotes()).toEqual({
    status: 'unavailable',
    reason: 'invalid-response',
  });
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('the deadline cancels stalled headers and a response that arrives after timeout', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  const fetcher = transport().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const task = getPublicModelQuotes();
  await vi.advanceTimersByTimeAsync(5001);
  expect(await task).toEqual({ status: 'unavailable', reason: 'unavailable' });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  const cancel = vi.fn();
  pending.resolve(new Response(new ReadableStream({ cancel })));
  await vi.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('the deadline also covers successful headers with a stalled body', async () => {
  vi.useFakeTimers();
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  const task = getPublicModelQuotes();
  await vi.advanceTimersByTimeAsync(5001);
  expect(await task).toEqual({ status: 'unavailable', reason: 'unavailable' });
  expect(cancel).toHaveBeenCalledTimes(1);
});

test('an external abort cleans the reader and listener without returning a stale quote', async () => {
  const controller = new AbortController();
  const remove = vi.spyOn(controller.signal, 'removeEventListener');
  const cancel = vi.fn();
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  const task = getPublicModelQuotes(controller.signal);
  await Promise.resolve();
  controller.abort();
  expect(await task).toEqual({ status: 'unavailable', reason: 'aborted' });
  expect(cancel).toHaveBeenCalledTimes(1);
  expect(remove).toHaveBeenCalledWith('abort', expect.any(Function));
});

test('an already aborted read makes no network request', async () => {
  const controller = new AbortController();
  controller.abort();
  const fetcher = transport();
  vi.stubGlobal('fetch', fetcher);
  expect(await getPublicModelQuotes(controller.signal)).toEqual({
    status: 'unavailable',
    reason: 'aborted',
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('Next framework control flow escapes the public quote availability wrapper', async () => {
  const error = Object.assign(new Error('Framework dynamic request'), {
    digest: 'DYNAMIC_SERVER_USAGE',
  });
  vi.stubGlobal('fetch', transport().mockRejectedValue(error));
  await expect(getPublicModelQuotes()).rejects.toBe(error);
});

test('a rejected stream cancellation cannot leak its private error or become an unhandled rejection', async () => {
  const cancel = vi.fn().mockRejectedValue(new Error('private stream cleanup detail'));
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array(2097153));
          },
          cancel,
        }),
        { headers: { 'Content-Type': 'application/json' } },
      ),
    ),
  );
  expect(await getPublicModelQuotes()).toEqual({
    status: 'unavailable',
    reason: 'invalid-response',
  });
  expect(cancel).toHaveBeenCalled();
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
});

test('external abort remains safe even when the upstream stream rejects cancellation', async () => {
  const controller = new AbortController();
  const cancel = vi.fn().mockRejectedValue(new Error('private cancellation detail'));
  vi.stubGlobal(
    'fetch',
    transport().mockResolvedValue(
      new Response(new ReadableStream({ cancel }), {
        headers: { 'Content-Type': 'application/json' },
      }),
    ),
  );
  const task = getPublicModelQuotes(controller.signal);
  await Promise.resolve();
  controller.abort();
  expect(await task).toEqual({ status: 'unavailable', reason: 'aborted' });
  await new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
});

test('a late response whose cancellation rejects does not leak a rejection after the deadline', async () => {
  vi.useFakeTimers();
  const pending = Promise.withResolvers<Response>();
  vi.stubGlobal('fetch', transport().mockReturnValue(pending.promise));
  const task = getPublicModelQuotes();
  await vi.advanceTimersByTimeAsync(5001);
  expect(await task).toEqual({ status: 'unavailable', reason: 'unavailable' });
  const cancel = vi.fn().mockRejectedValue(new Error('private late body cleanup'));
  pending.resolve(new Response(new ReadableStream({ cancel })));
  await vi.advanceTimersByTimeAsync(0);
  expect(cancel).toHaveBeenCalledTimes(1);
});

const page = (entries: unknown[], number: number, total = 101) =>
  Response.json({
    data: { items: entries, total, page: number, size: 100, group_ratio: { default: 1 } },
  });
test('quotes paginate all public models and reject changing totals or cross-page duplicates', async () => {
  const items = Array.from({ length: 101 }, (_, index) => ({
    ...model(),
    model_name: `vendor/${index}`,
  }));
  for (const mode of ['valid', 'total', 'duplicate']) {
    const fetcher = transport()
      .mockResolvedValueOnce(page(items.slice(0, 100), 1))
      .mockResolvedValueOnce(
        page(mode === 'duplicate' ? [items[0]] : items.slice(100), 2, mode === 'total' ? 100 : 101),
      );
    vi.stubGlobal('fetch', fetcher);
    const result = await getPublicModelQuotes();
    if (mode === 'valid') {
      expect(result.status).toBe('available');
      if (result.status === 'available') expect(result.quotes).toHaveLength(101);
    } else expect(result).toEqual({ status: 'unavailable', reason: 'invalid-response' });
  }
});

test('reuses cached public quotes when public cache TTL is enabled', async () => {
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
  const fetcher = transport().mockResolvedValue(page([model()], 1, 1));
  vi.stubGlobal('fetch', fetcher);
  const first = await getPublicModelQuotes();
  const second = await getPublicModelQuotes();
  expect(first.status).toBe('available');
  expect(second).toEqual(first);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
