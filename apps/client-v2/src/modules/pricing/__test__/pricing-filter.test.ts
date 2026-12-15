import { expect, test } from 'vitest';
import { modelPricingFixture } from '../../models/testing/pricing';
import { orderPricedFirst } from '../pricing-filter';
import type { PricingEntry } from '../pricing-contract';

function entry(id: string, priced: boolean): PricingEntry {
  return {
    id,
    modelId: id,
    name: id,
    slug: id,
    developer: 'Studio',
    category: 'image',
    modelKind: 'image',
    priceUnavailable: false,
    contextWindowTokens: null,
    ...(priced && {
      price: modelPricingFixture({
        modelId: id,
        modelName: id,
        available: true,
        priceVersion: 1,
        rows: [
          {
            discounted: false,
            category: 'image' as const,
            discount: null,
            durationPrices: [],
            durations: [],
            generateAudio: null,
            code: 'image',
            unit: 'image',
            priceMicro: '10000',
            resolution: null,
          },
        ],
      }),
    }),
  };
}

test('regression: models without a published rate move below priced models instead of interleaving', () => {
  const ordered = orderPricedFirst([
    entry('a', true),
    entry('b', false),
    entry('c', true),
    entry('d', false),
    entry('e', true),
  ]);
  expect(ordered.map(({ id }) => id)).toEqual(['a', 'c', 'e', 'b', 'd']);
});

test('the published order is kept when every model or no model has a rate', () => {
  expect(orderPricedFirst([entry('b', true), entry('a', true)]).map(({ id }) => id)).toEqual([
    'b',
    'a',
  ]);
  expect(orderPricedFirst([entry('b', false), entry('a', false)]).map(({ id }) => id)).toEqual([
    'b',
    'a',
  ]);
});
