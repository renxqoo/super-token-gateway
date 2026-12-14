import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing } from '../../../server';

const model = (model_name: string) => ({
  model_name,
  enable_groups: ['default'],
  supported_endpoint_types: ['openai'],
  pricing: { mode: 'ratio', model_ratio: 1, completion_ratio: 2 },
});
const reply = (data: unknown) => Response.json({ data });
beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example'));
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

const unlistedModel = 'vendor/peak-model';
const peakPrice = {
  currency: 'USD',
  unit: 'per_million_tokens',
  rates: { input: '0.3', output: '1.2' },
};

test('regression: an unlisted model exposes an official reference without an orderable quote', async () => {
  vi.stubEnv(
    'ONEASTER_UNLISTED_OFFICIAL_TOKEN_PRICES',
    JSON.stringify({ [unlistedModel]: peakPrice }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn().mockImplementation(() => Promise.resolve(new Response(null, { status: 404 }))),
  );
  expect(await getPublicModelPricing([unlistedModel, 'other-model'])).toEqual({
    status: 'available',
    models: [
      {
        modelId: unlistedModel,
        modelName: unlistedModel,
        available: false,
        rows: [],
        summaries: [],
        directoryPrice: null,
        pricingStatus: 'unavailable',
        trialKinds: [],
        officialTokenPrice: { input: '300000', output: '1200000' },
      },
    ],
  });
});

test.each(['{bad', '[]', '{"vendor/peak-model":{"currency":"EUR"}}'])(
  'invalid unlisted official prices leave the missing model unquoted (%s)',
  async (setting) => {
    vi.stubEnv('ONEASTER_UNLISTED_OFFICIAL_TOKEN_PRICES', setting);
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 404 })));
    expect(await getPublicModelPricing([unlistedModel])).toEqual({
      status: 'available',
      models: [],
    });
  },
);

test('a listed model keeps live prices and its gateway reference when an unlisted entry exists', async () => {
  vi.stubEnv(
    'ONEASTER_UNLISTED_OFFICIAL_TOKEN_PRICES',
    JSON.stringify({ [unlistedModel]: peakPrice }),
  );
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      reply({
        model: {
          ...model(unlistedModel),
          official_price: { ...peakPrice, rates: { input: '2', output: '5' } },
        },
        group_ratio: { default: 1 },
      }),
    ),
  );
  expect(await getPublicModelPricing([unlistedModel])).toMatchObject({
    status: 'available',
    models: [
      {
        available: true,
        officialTokenPrice: { input: '2000000', output: '5000000' },
        directoryPrice: { kind: 'token', input: { priceMicro: '1000000' } },
      },
    ],
  });
});
