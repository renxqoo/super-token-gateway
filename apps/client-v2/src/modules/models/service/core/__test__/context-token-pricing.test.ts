import { afterEach, expect, test, vi } from 'vitest';
import { getPublicModelPricing } from '../../../server';
import { parseModelCatalogDetail } from '../read-model-catalog.server';

function detail(
  expression: string,
  group = 1,
  {
    officialPrice = {
      currency: 'USD',
      unit: 'per_million_tokens',
      rates: { input: '2', output: '10' },
    },
    modelName = 'gpt-6-sol',
  }: { officialPrice?: unknown; modelName?: string } = {},
) {
  return parseModelCatalogDetail({
    data: {
      group_ratio: { default: group },
      model: {
        model_name: modelName,
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing: { mode: 'tiered_expr', billing_expr: expression },
        official_price: officialPrice,
      },
    },
  });
}

test('regression: GPT context pricing no longer disappears and retains both sides of the boundary', () => {
  const result = detail(
    'len <= 272000 ? tier("base", p * 0.9 + c * 4.5 + cr * 0.09 + cc * 1.125) : tier("long", p * 1.8 + c * 6.75 + cr * 0.18 + cc * 2.25)',
  );
  expect(result.rows).toMatchObject([
    {
      tokenDirection: 'input',
      priceMicro: '900000',
      contextRange: { minExclusive: 0, maxInclusive: 272000 },
    },
    {
      tokenDirection: 'output',
      priceMicro: '4500000',
      contextRange: { minExclusive: 0, maxInclusive: 272000 },
    },
    { tokenDirection: 'input', priceMicro: '1800000', contextRange: { minExclusive: 272000 } },
    { tokenDirection: 'output', priceMicro: '6750000', contextRange: { minExclusive: 272000 } },
  ]);
  expect(new Set(result.rows.map((row) => row.code)).size).toBe(4);
  expect(result.rows.every((row) => row.standardPriceMicro === undefined)).toBe(true);
  expect(result.textQuote).toBeNull();
});

test('regression: a generic official price does not imply a benchmark for every context tier', () => {
  const result = detail(
    'len <= 272000 ? tier("base", p * 1.8 + c * 9) : tier("long", p * 3.6 + c * 13.5)',
    1,
    {
      officialPrice: {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '4', output: '20' },
      },
      modelName: 'test-context-model',
    },
  );
  expect(result.rows.map((row) => row.officialPriceMicro)).toEqual([
    undefined,
    undefined,
    undefined,
    undefined,
  ]);
  expect(result.rows.map((row) => row.discount)).toEqual([null, null, null, null]);
  expect(result.summaries.map((summary) => summary.discount)).toEqual([null, null]);
  expect(result.directoryPrice).toMatchObject({ kind: 'token', discount: null });
  expect(result.rows.every((row) => row.standardPriceMicro === undefined)).toBe(true);
});

test('regression: long-context discount compares against the official rate for the same token range', () => {
  const result = detail(
    'len <= 272000 ? tier("base", p * 1 + c * 5) : tier("long", p * 2 + c * 7.5)',
  );
  expect(result.rows.map((row) => row.officialPriceMicro)).toEqual([
    '2000000',
    '10000000',
    '4000000',
    '15000000',
  ]);
  expect(result.rows.map((row) => row.discount)).toEqual([0.5, 0.5, 0.5, 0.5]);
  expect(result.directoryPrice).toMatchObject({
    kind: 'token',
    discount: 0.5,
    input: { priceMicro: '1000000' },
    output: { priceMicro: '5000000' },
  });
});

test('a sale range that crosses the official boundary has no comparable benchmark', () => {
  const result = detail(
    'len <= 300000 ? tier("base", p * 1 + c * 5) : tier("long", p * 2 + c * 7.5)',
  );
  expect(result.rows.map((row) => row.officialPriceMicro)).toEqual([
    undefined,
    undefined,
    '4000000',
    '15000000',
  ]);
  expect(result.rows.map((row) => row.discount)).toEqual([null, null, 0.5, 0.5]);
});

test('a zero official input reference survives when its tier applies while an invalid output reference stays missing', () => {
  const result = detail(
    'len <= 272000 ? tier("base", p * 0.9 + c * 4.5) : tier("long", p * 1.8 + c * 6.75)',
    1,
    {
      officialPrice: {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '0', output: 'NaN' },
      },
    },
  );
  expect(result.rows[0]).toMatchObject({
    officialPriceMicro: '0',
    priceMicro: '900000',
    discount: null,
  });
  expect(result.rows[1]).toMatchObject({ priceMicro: '4500000', discount: null });
  expect(result.rows[1].officialPriceMicro).toBeUndefined();
});

test('three context tiers preserve zero prices, decreasing rates and exact group multiplication', () => {
  const result = detail(
    'v1: len <= 100 ? tier("a", p * 0 + c * 8) : len <= 200 ? tier("b", p * 2 + c * 4) : tier("c", p * 1 + c * 2)',
    0.5,
  );
  expect(result.rows.map((row) => row.priceMicro)).toEqual([
    '0',
    '4000000',
    '1000000',
    '2000000',
    '500000',
    '1000000',
  ]);
  expect(result.rows.map((row) => row.contextRange)).toEqual([
    { minExclusive: 0, maxInclusive: 100 },
    { minExclusive: 0, maxInclusive: 100 },
    { minExclusive: 100, maxInclusive: 200 },
    { minExclusive: 100, maxInclusive: 200 },
    { minExclusive: 200 },
    { minExclusive: 200 },
  ]);
});

test.each([
  'len <= 0 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3)',
  'len <= 9007199254740992 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3)',
  'len <= 100 ? tier("a", p * 1 + c * 2) : len <= 100 ? tier("b", p * 2 + c * 3) : tier("c", p * 3 + c * 4)',
  'len <= 100 ? tier("a", p * 1 + c * 2) : len <= 50 ? tier("b", p * 2 + c * 3) : tier("c", p * 3 + c * 4)',
  'len < 100 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3)',
  'len <= 100 ? tier("a", p * 1 + c * 2) : tier("b", p * 2)',
  'len <= 100 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3 + fixed(1))',
  'len <= 100 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3 + cr * 0.0000001)',
  'len <= 100 ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 3) * 2',
  'len <= 100 ? tier("a", p * 1 + c * 2) :',
])('unsupported context expressions never publish a partial quote: %s', (expression) => {
  expect(detail(expression).rows).toEqual([]);
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

test.each(['0', '4000000'])(
  'a published same-condition standard price %s is not overwritten by the generic official rate',
  (standard) => {
    const result = parseModelCatalogDetail({
      data: {
        group_ratio: { default: 1 },
        model: {
          model_name: 'gpt-6-sol',
          enable_groups: ['default'],
          supported_endpoint_types: ['openai'],
          pricing: {
            rows: [
              {
                code: 'input',
                unit: 'million_tokens',
                price_micro: '1800000',
                standard_price_micro: standard,
              },
            ],
          },
          official_price: { currency: 'USD', unit: 'per_million_tokens', rates: { input: '2' } },
        },
      },
    });
    expect(result.rows[0].standardPriceMicro).toBe(standard);
    expect(result.rows[0].discount).toBe(standard === '0' ? null : 0.55);
  },
);

test('regression: Core context tiers reach the public pricing catalog without losing direction or bounds', async () => {
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://core.example');
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        data: {
          group_ratio: { default: 1 },
          model: {
            model_name: 'gpt-6-sol',
            enable_groups: ['default'],
            supported_endpoint_types: ['openai'],
            official_price: {
              currency: 'USD',
              unit: 'per_million_tokens',
              rates: { input: '2', output: '10' },
            },
            pricing: {
              mode: 'tiered_expr',
              billing_expr:
                'len <= 272000 ? tier("base", p * 0.9 + c * 4.5) : tier("long", p * 1.8 + c * 6.75)',
            },
          },
        },
      }),
    ),
  );
  expect(await getPublicModelPricing(['gpt-6-sol'])).toMatchObject({
    status: 'available',
    models: [
      {
        rows: [
          {
            tokenDirection: 'input',
            priceMicro: '900000',
            officialPriceMicro: '2000000',
            discount: 0.55,
            contextRange: { minExclusive: 0, maxInclusive: 272000 },
          },
          {
            tokenDirection: 'output',
            priceMicro: '4500000',
            officialPriceMicro: '10000000',
            discount: 0.55,
            contextRange: { minExclusive: 0, maxInclusive: 272000 },
          },
          {
            tokenDirection: 'input',
            priceMicro: '1800000',
            officialPriceMicro: '4000000',
            discount: 0.55,
            contextRange: { minExclusive: 272000 },
          },
          {
            tokenDirection: 'output',
            priceMicro: '6750000',
            officialPriceMicro: '15000000',
            discount: 0.55,
            contextRange: { minExclusive: 272000 },
          },
        ],
      },
    ],
  });
});
