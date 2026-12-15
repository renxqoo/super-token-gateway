import { describe, expect, test } from 'vitest';
import {
  consoleModelToCatalogDetail,
  readConsoleModelAliases,
} from '../console-model-mapper.server';

describe('consoleModelToCatalogDetail pricing & CMS modelId mapping', () => {
  test('parses text rational rates, cache prices, discount, and detail priceGroups', () => {
    const model = consoleModelToCatalogDetail({
      name: 'claude-opus-5-5',
      display_name: 'Claude Opus 5.5',
      operations: ['chat', 'responses', 'messages', 'gemini'],
      pricing: {
        currency: 'USD',
        list_rates: {
          input_tokens: { numerator: '4000000000000', denominator: '1' },
          output_tokens: { numerator: '20000000000000', denominator: '1' },
        },
        effective_rates: {
          input_tokens: { numerator: '1600000000000', denominator: '1' },
          output_tokens: { numerator: '8000000000000', denominator: '1' },
          cached_input_tokens: { numerator: '160000000000', denominator: '1' },
          cache_write_5m_tokens: { numerator: '2000000000000', denominator: '1' },
          cache_write_1h_tokens: { numerator: '3200000000000', denominator: '1' },
        },
      },
      catalog_metadata: {
        cms_model_id: 'anthropic/claude-opus-5-5',
        aliases: ['claude-opus-5.5'],
      },
    });
    expect(model).toMatchObject({
      modelName: 'claude-opus-5-5',
      kind: 'text',
      available: true,
      supportsChat: true,
      pricingStatus: 'available',
      directoryPrice: {
        kind: 'token',
        discount: 0.6,
        input: { priceMicro: '1600000', standardPriceMicro: '4000000', discounted: true },
        output: { priceMicro: '8000000', standardPriceMicro: '20000000', discounted: true },
      },
      textQuote: { inputPricePerMillion: '1600000', outputPricePerMillion: '8000000' },
    });
    expect(model?.priceGroups).toHaveLength(1);
    expect(model?.priceGroups[0]?.rates.map((r) => r.key)).toEqual([
      'input',
      'output',
      'cr',
      'cc',
      'cc1h',
    ]);
    expect(
      readConsoleModelAliases({
        name: 'claude-opus-5-5',
        catalog_metadata: {
          cms_model_id: 'anthropic/claude-opus-5-5',
          aliases: ['claude-opus-5.5'],
        },
      }),
    ).toEqual(['claude-opus-5-5', 'anthropic/claude-opus-5-5', 'claude-opus-5.5']);
  });

  test('parses image, video, and audio canonical Gateway operations and dimensions', () => {
    const img = consoleModelToCatalogDetail({
      name: 'nano-banana-3',
      operations: ['images'],
      pricing: {
        currency: 'USD',
        effective_rates: { images: { numerator: '40000000000000000', denominator: '1' } },
      },
    });
    expect(img).toMatchObject({
      kind: 'image',
      pricingStatus: 'available',
      directoryPrice: { kind: 'single', rate: { priceMicro: '40000', unit: 'image' } },
    });
    expect(img?.priceGroups).toHaveLength(1);

    const vid = consoleModelToCatalogDetail({
      name: 'happywan/video-prime',
      operations: ['videos'],
      pricing: {
        currency: 'USD',
        effective_rates: { video_seconds: { numerator: '80000000000000000', denominator: '1' } },
      },
    });
    expect(vid).toMatchObject({
      kind: 'video',
      pricingStatus: 'available',
      directoryPrice: { kind: 'single', rate: { priceMicro: '80000', unit: 'second' } },
    });

    const audio = consoleModelToCatalogDetail({
      name: 'suno',
      operations: ['music'],
      pricing: {
        currency: 'USD',
        effective_rates: { requests: { numerator: '50000000000000000', denominator: '1' } },
      },
    });
    expect(audio).toMatchObject({
      supportsSpeech: true,
      pricingStatus: 'available',
      directoryPrice: { kind: 'details', minimum: { priceCredits: '5', unit: 'task' } },
    });
  });
});
