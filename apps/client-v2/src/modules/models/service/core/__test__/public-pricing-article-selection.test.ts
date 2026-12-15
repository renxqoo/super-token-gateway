import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing } from '../../../server';

const model = (model_name: string) => ({
  model_name,
  enable_groups: ['default'],
  supported_endpoint_types: ['openai'],
  pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
});

const reply = (data: unknown) => Response.json({ data });

beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example/gateway-test'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('a hung quote does not block the models after the selection window fills', async () => {
  vi.useFakeTimers();
  const ids = Array.from({ length: 102 }, (_, index) => `article/Model-${index}`);
  const fetcher = vi.fn((url: URL) => {
    const id = url.searchParams.get('model') ?? '';
    if (id === ids[0]) return new Promise<Response>(() => {});
    return Promise.resolve(reply({ model: model(id), group_ratio: { default: 1 } }));
  });
  vi.stubGlobal('fetch', fetcher);
  const selection = getPublicModelPricing([...ids, ids[0]]);
  await vi.advanceTimersByTimeAsync(5000);
  const result = await selection;
  expect(result.status).toBe('available');
  if (result.status !== 'available') return;
  expect(result.models.map(({ modelId }) => modelId)).toEqual(ids.slice(1));
  expect(result.unavailableModelIds).toEqual([ids[0]]);
  expect(fetcher).toHaveBeenCalledTimes(ids.length);
});

test('concurrent large selections do not drop successful prices before their deadline', async () => {
  const selections = Array.from({ length: 7 }, (_entry, selection) =>
    Array.from({ length: 100 }, (_, index) => `article-${selection}/Model-${index}`),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL) => {
      const id = url.searchParams.get('model') ?? '';
      return Promise.resolve(reply({ model: model(id), group_ratio: { default: 1 } }));
    }),
  );
  const results = await Promise.all(selections.map((ids) => getPublicModelPricing(ids)));
  expect(
    results.map(
      (result) => result.status === 'available' && result.models.map(({ modelId }) => modelId),
    ),
  ).toEqual(selections);
});

test('a cold model waits when stale price refreshes fill the shared queue', async () => {
  vi.useFakeTimers();
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '1000');
  const stale = Array.from({ length: 130 }, (_, index) => `stale/Model-${index}`);
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL) => {
      const id = url.searchParams.get('model') ?? '';
      return new Promise<Response>((resolve) => {
        setTimeout(() => resolve(reply({ model: model(id), group_ratio: { default: 1 } })), 10);
      });
    }),
  );
  const initial = getPublicModelPricing(stale);
  await vi.advanceTimersByTimeAsync(100);
  expect(await initial).toMatchObject({ status: 'available' });
  await vi.advanceTimersByTimeAsync(1200);

  const ids = [...stale, 'new/Model'];
  const pricing = getPublicModelPricing(ids);
  await vi.advanceTimersByTimeAsync(200);
  const result = await pricing;
  expect(result.status === 'available' && result.models.map(({ modelId }) => modelId)).toEqual(ids);
});

test('pending Core quotes do not hide a fresh cached price later in the same block', async () => {
  vi.useFakeTimers();
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '1000');
  const cached = 'cached/Model-21';
  vi.stubGlobal(
    'fetch',
    vi.fn((url: URL) => {
      if (url.searchParams.get('model') === cached)
        return Promise.resolve(reply({ model: model(cached), group_ratio: { default: 1 } }));
      return new Promise<Response>(() => {});
    }),
  );
  expect(await getPublicModelPricing([cached])).toMatchObject({ status: 'available' });
  const stalled = Array.from({ length: 20 }, (_, index) => `stalled/Model-${index}`);
  const pricing = getPublicModelPricing([...stalled, cached]);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await pricing).toMatchObject({
    status: 'available',
    models: [{ modelId: cached }],
    unavailableModelIds: stalled,
  });
});

test('bulk pricing keeps non-minimum video tiers and exact fee amounts when directory rows are empty', async () => {
  const entry = {
    ...model('vendor/video'),
    supported_endpoint_types: ['openai-video'],
    pricing: {
      display: {
        version: 2,
        currency: 'USD',
        group: 'default',
        usage_fields: [
          { key: 'duration', unit: 'second', unit_quantity: '1' },
          { key: 'tokens', unit: 'token', unit_quantity: '1000000' },
          { key: 'input_duration', unit: 'second', unit_quantity: '1' },
        ],
        condition_fields: [{ key: 'resolution', values: ['480p', '720p'] }],
        rows: [
          {
            when: { resolution: '480p' },
            base_price_usd: '0.2',
            prices: { duration: '0.031000012', tokens: '10', input_duration: '0.05' },
          },
          {
            when: { resolution: '720p' },
            base_price_usd: '0.1',
            prices: { duration: '0.08', tokens: '5.5' },
          },
        ],
        examples: [],
      },
    },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.resolve(reply({ model: entry, group_ratio: { default: 0.5 } }))),
  );
  const summary = await getPublicModelPricing(['vendor/video']);
  expect(summary.status).toBe('available');
  if (summary.status === 'available') expect(summary.models[0]).not.toHaveProperty('priceGroups');
  const article = await getPublicModelPricing(['vendor/video'], { includePriceGroups: true });
  expect(article).toMatchObject({
    status: 'available',
    models: [
      {
        modelId: 'vendor/video',
        pricingStatus: 'available',
        rows: [],
        priceGroups: [
          {
            conditions: [{ key: 'resolution', value: '480p' }],
            rates: expect.arrayContaining([
              expect.objectContaining({
                key: 'duration',
                priceCredits: '3.1000012',
                unit: 'second',
                unitQuantity: '1',
              }),
              expect.objectContaining({
                key: 'tokens',
                priceCredits: '1000',
                unit: 'token',
                unitQuantity: '1000000',
              }),
            ]),
          },
          {
            conditions: [{ key: 'resolution', value: '720p' }],
            rates: expect.arrayContaining([
              expect.objectContaining({ key: 'duration', priceCredits: '8', unit: 'second' }),
              expect.objectContaining({ priceCredits: '10', unit: 'task', unitQuantity: '1' }),
            ]),
          },
        ],
      },
    ],
  });
  if (article.status === 'available')
    expect(article.models[0].priceGroups?.[0].rates.map(({ key }) => key)).not.toContain(
      'input_duration',
    );
});
