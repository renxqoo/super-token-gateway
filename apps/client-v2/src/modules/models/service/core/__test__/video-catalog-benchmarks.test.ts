import { videoSecondDisplay } from '../../../testing/video-quote';

import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';

test('regression: a published official video second price restores the v2 comparison and discount', () => {
  const detail = parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'fixture/video',
        supported_endpoint_types: ['openai-video'],
        enable_groups: ['default'],
        official_price: { currency: 'USD', unit: 'per_second', rates: { price: '0.2' } },
        pricing: { display: videoSecondDisplay({ '720p': '0.1', '1080p': '0.25' }) },
      },
    },
  });
  expect(detail.rows).toMatchObject([
    {
      resolution: '720p',
      priceMicro: '100000',
      officialPriceMicro: '200000',
      discount: 0.5,
      discounted: false,
    },
    {
      resolution: '1080p',
      priceMicro: '250000',
      officialPriceMicro: '200000',
      discount: -0.25,
      discounted: false,
    },
  ]);
  expect(detail.directoryPrice).toMatchObject({ kind: 'single', discount: 0.5 });
});

test.each([
  [{ price_micro: '100000', resolution: '720p' }, '250000', 0.6],
  [{ price_micro: '99000', resolution: '720p' }, undefined, 0.5],
  [{ price_micro: '100000', resolution: '1080p' }, undefined, 0.5],
  [{ price_micro: '100000', resolution: '720p', durations: [5] }, undefined, 0.5],
  [{ price_micro: '100000', resolution: '720p', standard_price_micro: 'invalid' }, undefined, 0.5],
] as const)(
  'v2 uses an explicitly published benchmark only on a matching valid row %j',
  (published, standard, discount) => {
    const detail = parseModelCatalogDetail({
      data: {
        model: {
          model_name: 'fixture/video',
          supported_endpoint_types: ['openai-video'],
          enable_groups: ['default'],
          official_price: { currency: 'USD', unit: 'per_second', rates: { price: '0.2' } },
          pricing: {
            display: videoSecondDisplay({ '720p': '0.1' }),
            rows: [
              { code: 'original', unit: 'second', standard_price_micro: '250000', ...published },
            ],
          },
        },
      },
    });
    expect(detail.rows[0].standardPriceMicro).toBe(standard);
    expect(detail.rows[0].discount).toBe(discount);
    expect(detail.rows[0].priceMicro).toBe('100000');
  },
);

test('the v2 audio condition preserves each rate and its own discount at the same resolution', () => {
  const display = videoSecondDisplay({ '720p': '0.07' });
  const detail = parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'fixture/video',
        supported_endpoint_types: ['openai-video'],
        enable_groups: ['default'],
        official_price: { currency: 'USD', unit: 'per_second', rates: { price: '0.084' } },
        pricing: {
          display: {
            ...display,
            condition_fields: [
              ...display.condition_fields,
              { key: 'generate_audio', values: [false, true] },
            ],
            rows: [
              {
                when: { resolution: '720p', generate_audio: false },
                base_price_usd: '0',
                prices: { duration: '0.07' },
              },
              {
                when: { resolution: '720p', generate_audio: true },
                base_price_usd: '0',
                prices: { duration: '0.1' },
              },
            ],
          },
        },
      },
    },
  });
  expect(detail.rows).toMatchObject([
    { resolution: '720p', generateAudio: false, discount: 0.166 },
    { resolution: '720p', generateAudio: true, discount: -0.19 },
  ]);
});
