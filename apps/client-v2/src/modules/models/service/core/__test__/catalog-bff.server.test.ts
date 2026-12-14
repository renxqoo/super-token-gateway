import { coreGenerationFixture } from '../../../../playground/testing';
import { videoSecondDisplay } from '../../../testing/video-quote';
import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';
function envelope(pricing: unknown) {
  return {
    data: {
      model: {
        model_name: 'model',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing,
      },
      group_ratio: { default: 0.5 },
    },
  };
}
test('identical provider expressions with incompatible usage units never advertise a shared image price', () => {
  const expression =
    'u("resolution") == "1K" ? tier("1K", u("image_count") * 0.02) : tier("2K", u("image_count") * 0.04)';
  const schema = { image_count: { unit: 'count' }, resolution: { enum: ['1K', '2K'] } };
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr: expression,
    billing_usage_schema: schema,
    billing_plugin_variants: [
      { mode: 'tiered_expr', billing_expr: expression, billing_usage_schema: schema },
      {
        mode: 'tiered_expr',
        billing_expr: expression,
        billing_usage_schema: { ...schema, image_count: { unit: 'token' } },
      },
    ],
  });
  value.data.model.supported_endpoint_types = ['image-generation'];
  expect(parseModelCatalogDetail(value)).toMatchObject({
    pricingStatus: 'unavailable',
    rows: [],
    summaries: [],
    directoryPrice: null,
  });
});

test.each([101, 120])(
  'video generation exposes %i eligible durations independently of pricing',
  (count) => {
    const durations = Array.from({ length: count }, (_, index) => index + 1);
    const value = envelope({ display: videoSecondDisplay({ '720p': '0.002' }) });
    value.data.model.supported_endpoint_types = ['openai-video'];
    const capability = coreGenerationFixture('runway');
    Object.assign(value.data.model, {
      generation_capabilities: {
        version: 1,
        visual: { ...capability?.visual, specifications: [{ resolution: '720p', durations }] },
      },
    });
    const detail = parseModelCatalogDetail(value);
    expect(detail.videoDurations).toEqual(durations);
    expect(detail.rows).toMatchObject([{ priceMicro: '2000', durationPrices: [] }]);
  },
);

test('regression: GPT Image 2.5 discounts use the displayed reference while preserving its source', () => {
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr:
      'u("resolution") == "1K" ? tier("1K", u("image_count") * 0.023715) : u("resolution") == "2K" ? tier("2K", u("image_count") * 0.04815) : tier("4K", u("image_count") * 0.080055)',
    billing_usage_schema: {
      image_count: { unit: 'count' },
      resolution: { enum: ['1K', '1.5K', '2K', '4K'] },
    },
  });
  value.data.model.model_name = 'gpt-image-2.5';
  value.data.model.supported_endpoint_types = ['image-generation'];
  value.data.group_ratio.default = 1;
  Object.assign(value.data.model, {
    official_price: { currency: 'USD', unit: 'per_image', rates: { price: '0.0527' } },
    generation_capabilities: {
      version: 1,
      visual: {
        kind: 'image',
        specifications: ['1K', '2K', '4K'].map((resolution) => ({ resolution })),
      },
    },
  });
  const detail = parseModelCatalogDetail(value);
  expect(
    detail.rows.map((row) => [
      row.resolution,
      row.priceMicro,
      row.officialPriceMicro,
      row.discount,
    ]),
  ).toEqual([
    ['1K', '23715', '52700', 0.55],
    ['2K', '48150', '52700', 0.086],
    ['4K', '80055', '52700', -0.519],
  ]);
  expect(detail.directoryPrice).toMatchObject({
    kind: 'single',
    rate: { priceMicro: '23715', discounted: false },
    discount: 0.55,
  });
});

test('regression: provider enum order does not hide identical configured prices', () => {
  const expression =
    'u("resolution") == "1K" ? tier("1K", u("image_count") * 0.02) : tier("2K", u("image_count") * 0.04)';
  const schema = { image_count: { unit: 'count' }, resolution: { enum: ['1K', '2K'] } };
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr: expression,
    billing_usage_schema: schema,
    billing_plugin_variants: [
      {
        mode: 'tiered_expr',
        billing_expr: expression,
        billing_usage_schema: { ...schema, resolution: { enum: ['2K', '1K'] } },
      },
    ],
  });
  value.data.model.supported_endpoint_types = ['image-generation'];
  expect(parseModelCatalogDetail(value)).toMatchObject({
    pricingStatus: 'available',
    rows: [
      { resolution: '1K', priceMicro: '10000' },
      { resolution: '2K', priceMicro: '20000' },
    ],
  });
});
