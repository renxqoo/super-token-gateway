import { videoSecondDisplay } from '../../../testing/video-quote';
import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';

function catalog(pricing: unknown, endpoint = 'openai', officialPrice?: unknown) {
  return parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'model',
        enable_groups: ['default'],
        supported_endpoint_types: [endpoint],
        pricing,
        official_price: officialPrice,
      },
      group_ratio: { default: 1 },
    },
  });
}

test('context card minima keep input and output separate when the cheapest tiers differ', () => {
  const detail = catalog({
    mode: 'tiered_expr',
    billing_expr:
      'len <= 272000 ? tier("short", p * 0.9 + c * 4.5) : tier("long", p * 0.45 + c * 6.75)',
  });
  expect(detail.directoryPrice).toMatchObject({
    kind: 'token',
    input: { priceMicro: '450000' },
    output: { priceMicro: '4500000' },
    discount: null,
  });
});

test('image directory discount uses the matched benchmark at the cheapest condition', () => {
  const detail = catalog(
    {
      rows: [
        {
          code: '2k',
          unit: 'image',
          resolution: '2K',
          price_micro: '40000',
          standard_price_micro: '80000',
        },
        {
          code: '1k',
          unit: 'image',
          resolution: '1K',
          price_micro: '15000',
          standard_price_micro: '30000',
        },
      ],
    },
    'image-generation',
  );
  expect(detail.directoryPrice).toMatchObject({
    kind: 'single',
    rate: { priceMicro: '15000', standardPriceMicro: '30000', resolution: '1K', discounted: true },
    discount: 0.5,
  });
  expect(detail.summaries).toMatchObject([{ minimum: '15000', maximum: '40000' }]);
});

test('tied cheapest conditions use the lowest matching benchmark and lose the discount if one has none', () => {
  const first = {
    code: 'fast',
    unit: 'image',
    resolution: '1K',
    price_micro: '15000',
    standard_price_micro: '60000',
  };
  const second = {
    code: 'quality',
    unit: 'image',
    resolution: '1K',
    price_micro: '15000',
    standard_price_micro: '30000',
  };
  expect(catalog({ rows: [first, second] }).directoryPrice).toMatchObject({
    kind: 'single',
    rate: { standardPriceMicro: '30000' },
    discount: 0.5,
  });
  expect(
    catalog({ rows: [first, { ...second, standard_price_micro: undefined }] }).directoryPrice,
  ).toMatchObject({
    kind: 'single',
    rate: { discounted: false },
    discount: null,
  });
});

test('different input and output discounts never become a shared token discount', () => {
  const detail = catalog({
    rows: [
      {
        code: 'input',
        unit: 'million_tokens',
        price_micro: '30000',
        standard_price_micro: '50000',
      },
      {
        code: 'output',
        unit: 'million_tokens',
        price_micro: '150000',
        standard_price_micro: '200000',
      },
    ],
  });
  expect(detail.rows.map((row) => row.discount)).toEqual([0.4, 0.25]);
  expect(detail.directoryPrice).toMatchObject({
    kind: 'token',
    input: { priceMicro: '30000' },
    output: { priceMicro: '150000' },
    discount: null,
  });
});

test('tied minimum rows conservatively summarize discounts across standard and reference benchmarks', () => {
  const detail = catalog(
    {
      rows: [
        {
          code: 'fast',
          unit: 'image',
          price_micro: '15000',
          resolution: '1K',
          standard_price_micro: '60000',
        },
        { code: 'quality', unit: 'image', price_micro: '15000', resolution: '2K' },
      ],
    },
    'image-generation',
    { currency: 'USD', unit: 'per_image', rates: { price: '0.03' } },
  );
  expect(detail.rows.map((row) => row.discount)).toEqual([0.75, 0.5]);
  expect(detail.summaries[0]).toMatchObject({ minimum: '15000', discount: 0.5, discounted: false });
  expect(detail.directoryPrice).toMatchObject({ kind: 'single', discount: 0.5 });
});

test.each([
  { price: '99999', standard: '100000', discount: 0, discounted: true },
  { price: '0', standard: '0', discount: null, discounted: false },
  { price: '80055', standard: '52700', discount: -0.519, discounted: false },
] as const)(
  'benchmark precision handles price $price and standard $standard without claiming false savings',
  ({ price, standard, discount, discounted }) => {
    const detail = catalog({
      rows: [{ code: 'image', unit: 'image', price_micro: price, standard_price_micro: standard }],
    });
    expect(detail.rows[0]).toMatchObject({ discount, discounted });
    expect(detail.summaries[0]).toMatchObject({ discount, discounted });
  },
);

test('video v2 rates preserve precision above the safe integer limit without predicting clip totals', () => {
  const detail = catalog(
    { display: videoSecondDisplay({ '720p': '9007199254.740993' }) },
    'openai-video',
  );
  expect(detail.videoQuote?.rows[0].fees[0].priceCredits).toBe('900719925474.0993');
  expect(detail.rows).toMatchObject([{ priceMicro: '9007199254740993', durationPrices: [] }]);
});
