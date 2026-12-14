import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing } from '../../../server';

function quote(id: string) {
  return Response.json({
    data: {
      model: {
        model_name: id,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
      },
      group_ratio: { default: 1 },
    },
  });
}

function holdQuotes() {
  const pending: { id: string; signal: AbortSignal; resolve: (value: Response) => void }[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation((input, options) => {
    const url = input instanceof Request ? input.url : input.toString();
    const id = new URL(url).searchParams.get('model');
    if (!id || !options?.signal) throw new Error('Expected a cancellable model quote');
    const { signal } = options;
    return new Promise<Response>((resolve) => {
      pending.push({ id, signal, resolve });
    });
  });
  vi.stubGlobal('fetch', fetcher);
  return { pending, fetcher };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example/gateway-test');
});
afterEach(async () => {
  await vi.advanceTimersByTimeAsync(5000);
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('regression: overlapping public selections share pending quotes but subsequent reads stay fresh', async () => {
  const { pending, fetcher } = holdQuotes();
  const first = getPublicModelPricing(['vendor/model']);
  const second = getPublicModelPricing(['vendor/model']);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(1);
  pending[0].resolve(quote('vendor/model'));
  expect(await first).toMatchObject({ status: 'available', models: [{ modelId: 'vendor/model' }] });
  expect(await second).toEqual(await first);
  const fresh = getPublicModelPricing(['vendor/model']);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  pending[1].resolve(quote('vendor/model'));
  expect(await fresh).toMatchObject({ status: 'available' });
  expect(vi.getTimerCount()).toBe(0);
});

test('different page languages do not share a pending Core quote', async () => {
  const { pending, fetcher } = holdQuotes();
  const english = getPublicModelPricing(['shared'], { locale: 'en' });
  const arabic = getPublicModelPricing(['shared'], { locale: 'ar' });
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(
    fetcher.mock.calls.map((call) => new Headers(call[1]?.headers).get('accept-language')),
  ).toEqual(['en', 'ar']);
  for (const entry of pending) entry.resolve(quote('shared'));
  expect((await english).status).toBe('available');
  expect((await arabic).status).toBe('available');
});

test.each(['0', '1000'])(
  'one expired selection cannot cancel a later Core subscriber at cache TTL %s',
  async (ttl) => {
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', ttl);
    const { pending, fetcher } = holdQuotes();
    const first = getPublicModelPricing(['shared']);
    await vi.advanceTimersByTimeAsync(1000);
    const second = getPublicModelPricing(['shared']);
    await vi.advanceTimersByTimeAsync(4000);
    expect(await first).toEqual({ status: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(pending[0].signal.aborted).toBe(false);
    pending[0].resolve(quote('shared'));
    expect(await second).toMatchObject({ status: 'available', models: [{ modelId: 'shared' }] });
    expect(pending[0].signal.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  },
);

test.each(['0', '1000'])(
  'a model page caps parallel quote calls with a cache TTL of %s ms',
  async (ttl) => {
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', ttl);
    const { pending, fetcher } = holdQuotes();
    const selection = getPublicModelPricing(Array.from({ length: 40 }, (_, i) => `model-${i}`));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(20);
    pending[0].resolve(quote('model-0'));
    await vi.advanceTimersByTimeAsync(0);
    expect(fetcher).toHaveBeenCalledTimes(21);
    expect(pending[20].id).toBe('model-20');
    await vi.advanceTimersByTimeAsync(5000);
    expect(await selection).toMatchObject({
      status: 'available',
      models: [{ modelId: 'model-0' }],
      unavailableModelIds: Array.from({ length: 39 }, (_, i) => `model-${i + 1}`),
    });
    expect(fetcher).toHaveBeenCalledTimes(21);
    expect(pending.every(({ signal }) => signal.aborted)).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
    const recovery = getPublicModelPricing(['recovery']);
    await vi.advanceTimersByTimeAsync(0);
    pending[21].resolve(quote('recovery'));
    expect(await recovery).toMatchObject({ status: 'available' });
  },
);

test('a hung stale detail refresh releases its slot and a later Core quote recovers', async () => {
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '100');
  const { pending } = holdQuotes();
  const first = getPublicModelPricing(['stale-refresh']);
  await vi.advanceTimersByTimeAsync(0);
  pending[0].resolve(quote('stale-refresh'));
  await expect(first).resolves.toMatchObject({ status: 'available' });
  await vi.advanceTimersByTimeAsync(100);

  await expect(getPublicModelPricing(['stale-refresh'])).resolves.toMatchObject({
    status: 'available',
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(pending[1].signal.aborted).toBe(false);
  await vi.advanceTimersByTimeAsync(10_000);
  expect(pending[1].signal.aborted).toBe(true);

  const recovery = getPublicModelPricing(['stale-refresh']);
  await vi.advanceTimersByTimeAsync(0);
  pending[2].resolve(quote('stale-refresh'));
  await expect(recovery).resolves.toMatchObject({ status: 'available' });
  expect(vi.getTimerCount()).toBe(0);
});

test('continuous subscribers cannot keep a stalled upstream request alive indefinitely', async () => {
  const { pending, fetcher } = holdQuotes();
  const first = getPublicModelPricing(['stalled']);
  await vi.advanceTimersByTimeAsync(4000);
  const second = getPublicModelPricing(['stalled']);
  await vi.advanceTimersByTimeAsync(4000);
  const third = getPublicModelPricing(['stalled']);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await Promise.all([first, second, third])).toEqual([
    { status: 'unavailable' },
    { status: 'unavailable' },
    { status: 'unavailable' },
  ]);
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(pending[0].signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('pending quotes are isolated by origin and a throttled quote can be retried', async () => {
  const { pending, fetcher } = holdQuotes();
  const first = getPublicModelPricing(['same']);
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://second.example/gateway-test');
  const second = getPublicModelPricing(['same']);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(2);
  pending[0].resolve(new Response(null, { status: 429 }));
  pending[1].resolve(quote('same'));
  expect(await first).toEqual({ status: 'unavailable' });
  expect(await second).toMatchObject({ status: 'available' });
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example/gateway-test');
  const retry = getPublicModelPricing(['same']);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledTimes(3);
  pending[2].resolve(quote('same'));
  expect(await retry).toMatchObject({ status: 'available' });
});

test('the pending-key budget rejects excess work and releases capacity after cancellation', async () => {
  const { fetcher } = holdQuotes();
  const selections = Array.from({ length: 128 }, (_, index) =>
    getPublicModelPricing([`pending-${index}`]),
  );
  expect(await getPublicModelPricing(['overflow'])).toEqual({ status: 'unavailable' });
  await vi.advanceTimersByTimeAsync(5000);
  expect((await Promise.all(selections)).every(({ status }) => status === 'unavailable')).toBe(
    true,
  );
  expect(fetcher).toHaveBeenCalledTimes(20);
  expect(vi.getTimerCount()).toBe(0);
});

test('a cancelled catalog consumer releases its quote without cancelling an overlapping SSR consumer', async () => {
  const { pending, fetcher } = holdQuotes();
  const controller = new AbortController();
  const catalog = getPublicModelPricing(['shared-cancelled'], { signal: controller.signal });
  const ssr = getPublicModelPricing(['shared-cancelled']);
  await vi.advanceTimersByTimeAsync(0);
  expect(fetcher).toHaveBeenCalledOnce();
  controller.abort();
  expect(await catalog).toEqual({ status: 'unavailable' });
  expect(pending[0].signal.aborted).toBe(false);
  pending[0].resolve(quote('shared-cancelled'));
  expect(await ssr).toMatchObject({
    status: 'available',
    models: [{ modelId: 'shared-cancelled' }],
  });
  expect(pending[0].signal.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('cancelling the final catalog consumer aborts the upstream quote and its deadline', async () => {
  const { pending } = holdQuotes();
  const controller = new AbortController();
  const catalog = getPublicModelPricing(['only-cancelled'], { signal: controller.signal });
  await vi.advanceTimersByTimeAsync(0);
  controller.abort();
  expect(pending[0].signal.aborted).toBe(true);
  expect(await catalog).toEqual({ status: 'unavailable' });
  expect(vi.getTimerCount()).toBe(0);
});

test('reuses cached Core model details when public cache TTL is enabled', async () => {
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(quote('cached/model'));
  vi.stubGlobal('fetch', fetcher);
  const first = await getPublicModelPricing(['cached/model']);
  const second = await getPublicModelPricing(['cached/model']);
  expect(first).toMatchObject({ status: 'available', models: [{ modelId: 'cached/model' }] });
  expect(second).toEqual(first);
  expect(fetcher).toHaveBeenCalledTimes(1);
});
