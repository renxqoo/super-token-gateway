import { describe, expect, test } from 'vitest';
import { consoleModelToCatalogDetail } from '../console-model-mapper.server';

describe('consoleModelToCatalogDetail rational pricing regression', () => {
  test('parses nested pricing.effective_rates per-token rationals and chat operation', () => {
    const model = consoleModelToCatalogDetail({
      name: 'gpt-4o',
      display_name: 'GPT-4o',
      operations: ['chat'],
      pricing: {
        currency: 'USD',
        effective_rates: {
          input_tokens: { numerator: '2500000000000', denominator: '1' },
          output_tokens: { numerator: '10000000000000', denominator: '1' },
        },
      },
    });
    expect(model).toMatchObject({
      modelName: 'gpt-4o',
      displayName: 'GPT-4o',
      kind: 'text',
      available: true,
      supportsChat: true,
      pricingStatus: 'available',
      textQuote: {
        id: 'gpt-4o',
        inputPricePerMillion: '2500000',
        outputPricePerMillion: '10000000',
      },
    });
  });
});
