import { videoSecondDisplay } from '../../../testing/video-quote';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing, getPublicPricingCatalog } from '../../../server';
const model = (model_name = 'model') => ({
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
test('exact IDs are deduplicated and queried with full slash name and prefix', async () => {
  const fetcher = vi
    .fn()
    .mockResolvedValue(reply({ model: model('vendor/model'), group_ratio: { default: 1 } }));
  vi.stubGlobal('fetch', fetcher);
  expect(
    await getPublicModelPricing(['vendor/model', 'vendor/model'], { locale: 'ar' }),
  ).toMatchObject({
    status: 'available',
    models: [
      {
        modelId: 'vendor/model',
        supportsChat: true,
        rows: [{ priceMicro: '1000000' }, { priceMicro: '2000000' }],
      },
    ],
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(new Headers(fetcher.mock.calls[0][1]?.headers).get('accept-language')).toBe('ar');
  expect(String(fetcher.mock.calls[0][0])).toBe(
    'https://core.example/gateway-test/oneaster/v1/model-catalog/detail?model=vendor%2Fmodel',
  );
});
test('empty selection does no I/O and missing model is an empty price result', async () => {
  const fetcher = vi.fn().mockResolvedValue(new Response(null, { status: 404 }));
  vi.stubGlobal('fetch', fetcher);
  expect(await getPublicModelPricing([])).toEqual({ status: 'available', models: [] });
  expect(fetcher).not.toHaveBeenCalled();
  expect(await getPublicModelPricing(['model'])).toEqual({ status: 'available', models: [] });
});
test('Core published market and transaction prices reach the directory with their condition', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      reply({
        model: {
          ...model('vendor/image'),
          supported_endpoint_types: ['image-generation'],
          pricing: {
            rows: [
              {
                code: '1k',
                unit: 'image',
                resolution: '1K',
                price_micro: '15000',
                standard_price_micro: '30000',
              },
            ],
          },
        },
      }),
    ),
  );
  expect(await getPublicModelPricing(['vendor/image'])).toMatchObject({
    status: 'available',
    models: [
      {
        modelId: 'vendor/image',
        rows: [
          {
            durations: [],
            generateAudio: null,
            code: '1k',
            unit: 'image',
            resolution: '1K',
            priceMicro: '15000',
            standardPriceMicro: '30000',
          },
        ],
      },
    ],
  });
});
test('video list and detail both use the published default-group v2 rate without using official token prices as seconds', async () => {
  const entry = {
    ...model('bytedance/seedance-2-5'),
    supported_endpoint_types: ['openai-video'],
    official_price: { currency: 'USD', unit: 'per_million_tokens', rates: { output: '10.7' } },
    pricing: { display: videoSecondDisplay({ '480p': '0.14', '720p': '0.315', '1080p': '0.79' }) },
  };
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL) =>
      Promise.resolve(
        input.pathname.endsWith('/detail')
          ? reply({ model: entry, group_ratio: { default: 0.5 } })
          : reply({ items: [entry], page: 1, size: 100, total: 1, group_ratio: { default: 0.5 } }),
      ),
    ),
  );
  for (const result of [
    await getPublicModelPricing([entry.model_name]),
    await getPublicPricingCatalog(),
  ]) {
    expect(result).toMatchObject({
      status: 'available',
      models: [
        {
          modelId: entry.model_name,
          directoryPrice: { kind: 'single', discount: null, rate: { priceMicro: '140000' } },
          rows: [
            { resolution: '480p', priceMicro: '140000' },
            { resolution: '720p', priceMicro: '315000' },
            { resolution: '1080p', priceMicro: '790000' },
          ],
        },
      ],
    });
    if (result.status === 'available') {
      expect(result.models[0].rows.every((row) => row.officialPriceMicro === undefined)).toBe(true);
    }
  }
});

test.each(['', ' bad', 'vendor//name', 'vendor/../name', 'x'.repeat(256)])(
  'invalid selection %s does no I/O',
  async (id) => {
    const fetcher = vi.fn();
    vi.stubGlobal('fetch', fetcher);
    expect(await getPublicModelPricing([id])).toEqual({ status: 'unavailable' });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test('catalog preserves all pages and gateway-only model names', async () => {
  const items = Array.from({ length: 101 }, (_, index) => model(`vendor/${index}`));
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      reply({
        items: items.slice(0, 100),
        total: 101,
        page: 1,
        size: 100,
        group_ratio: { default: 1 },
      }),
    )
    .mockResolvedValueOnce(
      reply({
        items: items.slice(100),
        total: 101,
        page: 2,
        size: 100,
        group_ratio: { default: 1 },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const result = await getPublicPricingCatalog();
  expect(result).toMatchObject({ status: 'available' });
  if (result.status === 'available') expect(result.models).toHaveLength(101);
  expect(fetcher).toHaveBeenCalledTimes(2);
});
test.each([
  { items: [], total: '0', page: 1, size: 100 },
  { items: [], total: 1, page: 1, size: 100 },
  { items: [], total: 0, page: 2, size: 100 },
  { items: [], total: 0, page: 1, size: 20 },
  { items: [model(), model()], total: 2, page: 1, size: 100 },
])('invalid catalog page %j stays unavailable', async (data) => {
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(reply(data)));
  expect(await getPublicPricingCatalog()).toEqual({ status: 'unavailable' });
});
test('HTTP failures, non-JSON and failed transport do not leak request details', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(new Response('not-json'))
    .mockRejectedValueOnce(new Error('private transport'));
  vi.stubGlobal('fetch', fetcher);
  for (let i = 0; i < 3; i++)
    expect(await getPublicModelPricing(['model'])).toEqual({ status: 'unavailable' });
});

test('regression: one failed lookup leaves the other confirmed quotes and distinguishes a 404', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn((input: URL) => {
      const id = input.searchParams.get('model');
      if (id === 'failed') return Promise.resolve(new Response(null, { status: 503 }));
      if (id === 'missing') return Promise.resolve(new Response(null, { status: 404 }));
      return Promise.resolve(reply({ model: model('known'), group_ratio: { default: 1 } }));
    }),
  );
  expect(await getPublicModelPricing(['failed', 'known', 'missing'])).toMatchObject({
    status: 'available',
    models: [{ modelId: 'known' }],
    unavailableModelIds: ['failed'],
  });
});

test('one overall deadline aborts hung lookups even when transport ignores cancellation', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => new Promise(() => {}));
  vi.stubGlobal('fetch', fetcher);
  const result = getPublicModelPricing(['a', 'b']);
  await vi.advanceTimersByTimeAsync(5000);
  expect(await result).toEqual({ status: 'unavailable' });
  expect(fetcher.mock.calls.every(([, options]) => options?.signal?.aborted)).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('catalog page accepts a long identifier used as native fallback display name', async () => {
  const modelName = `vendor/${'x'.repeat(193)}`;
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      reply({
        items: [{ ...model(modelName), display_name: modelName }],
        total: 1,
        page: 1,
        size: 100,
        group_ratio: { default: 1 },
      }),
    ),
  );
  expect(await getPublicPricingCatalog()).toMatchObject({
    status: 'available',
    models: [{ modelId: modelName, modelName, displayName: modelName }],
  });
});

test('regression: grouped Core resolution expressions still publish the configured unit prices', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      reply({
        model: {
          ...model('local-image'),
          supported_endpoint_types: ['image-generation'],
          pricing: {
            mode: 'tiered_expr',
            billing_expr:
              'u("resolution") == "1K" ? (tier("1K", u("image_count") * 0.023715)) : (tier("2K", u("image_count") * 0.04815))',
            billing_usage_schema: {
              image_count: { unit: 'count' },
              resolution: { enum: ['1K', '2K'] },
            },
          },
        },
        group_ratio: { default: 1 },
      }),
    ),
  );
  expect(await getPublicModelPricing(['local-image'])).toMatchObject({
    status: 'available',
    models: [
      {
        modelId: 'local-image',
        rows: [
          { resolution: '1K', priceMicro: '23715' },
          { resolution: '2K', priceMicro: '48150' },
        ],
      },
    ],
  });
});

test.each([
  'u("resolution") == "1K" ? (tier("1K", u("image_count") * 0.02)) : (tier("2K", u("image_count") * 0.04)',
  'u("resolution") == "1K" ? (tier("1K", u("image_count") * 0.02 + 1)) : (tier("2K", u("image_count") * 0.04))',
])(
  'group normalization does not publish a partial quote for an invalid or non-linear expression',
  async (billing_expr) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reply({
          model: {
            ...model('local-image'),
            supported_endpoint_types: ['image-generation'],
            pricing: {
              mode: 'tiered_expr',
              billing_expr,
              billing_usage_schema: {
                image_count: { unit: 'count' },
                resolution: { enum: ['1K', '2K'] },
              },
            },
          },
          group_ratio: { default: 1 },
        }),
      ),
    );
    expect(await getPublicModelPricing(['local-image'])).toMatchObject({
      status: 'available',
      models: [{ rows: [] }],
    });
  },
);

test.each([
  {
    endpoint: 'openai',
    unit: 'per_million_tokens',
    rates: { input: '2.125', output: '10' },
    pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
    expected: [
      ['input', '2125000'],
      ['output', '10000000'],
    ],
  },
  {
    endpoint: 'image-generation',
    unit: 'per_image',
    rates: { price: '0.219' },
    pricing: { mode: 'per_request', model_price: 0.1 },
    expected: [['image', '219000']],
  },
])(
  'regression: Core official_price $unit reaches the benchmark without applying the billing group multiplier',
  async ({ endpoint, unit, rates, pricing, expected }) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reply({
          model: {
            ...model(),
            supported_endpoint_types: [endpoint],
            official_price: { currency: 'USD', unit, rates },
            pricing,
          },
          group_ratio: { default: 0.5 },
        }),
      ),
    );
    const result = await getPublicModelPricing(['model']);
    expect(result.status).toBe('available');
    if (result.status === 'available')
      expect(result.models[0].rows.map((row) => [row.code, row.standardPriceMicro])).toEqual(
        expected,
      );
  },
);

test.each([
  { currency: 'EUR', unit: 'per_image', rates: { price: '0.2' } },
  { currency: 'USD', unit: 'per_second', rates: { price: '0.2' } },
  { currency: 'USD', unit: 'per_image', rates: { price: '0.00000001' } },
  { currency: 'USD', unit: 'per_image', rates: { price: 'invalid' } },
])(
  'an incompatible or unrepresentable official price %j never fabricates a benchmark',
  async (official_price) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        reply({
          model: {
            ...model(),
            supported_endpoint_types: ['image-generation'],
            official_price,
            pricing: { mode: 'per_request', model_price: 0.1 },
          },
          group_ratio: { default: 1 },
        }),
      ),
    );
    const result = await getPublicModelPricing(['model']);
    expect(result.status).toBe('available');
    if (result.status === 'available')
      expect(result.models[0].rows[0].standardPriceMicro).toBeUndefined();
  },
);
