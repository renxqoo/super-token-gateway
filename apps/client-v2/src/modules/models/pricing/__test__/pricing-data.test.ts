import { expect, test } from 'vitest';
import { createPricingRates, hasPricingConditions, needsPricingDetails } from '../pricing-data';

test('both Core projections preserve zero, false audio and every condition without changing micro precision', () => {
  const rates = createPricingRates([
    {
      discounted: false,
      category: 'input' as const,
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'input',
      unit: 'million_tokens',
      priceMicro: '0',
    },
    {
      discounted: false,
      category: 'output' as const,
      discount: null,
      durationPrices: [],
      code: 'output',
      unit: 'million_tokens',
      priceMicro: '9007199254740993',
      resolution: null,
      durations: [],
      generateAudio: null,
    },
    {
      discounted: false,
      category: 'video' as const,
      discount: null,
      durationPrices: [
        { duration: 5, priceMicro: '100015' },
        { duration: 10, priceMicro: '200030' },
      ],
      code: 'media',
      unit: 'second',
      priceMicro: '20003',
      resolution: '720p',
      durations: [5, 10],
      generateAudio: false,
    },
  ]);
  expect(rates[0]).toMatchObject({
    category: 'input',
    priceMicro: '0',
    resolution: null,
    durations: [],
    generateAudio: null,
  });
  expect(rates[1]).toMatchObject({ category: 'output', priceMicro: '9007199254740993' });
  expect(rates[2]).toEqual({
    discounted: false,
    id: 'media',
    code: 'media',
    discount: null,
    durationPrices: [
      { duration: 5, priceMicro: '100015' },
      { duration: 10, priceMicro: '200030' },
    ],
    category: 'video',
    unit: 'second',
    priceMicro: '20003',
    resolution: '720p',
    durations: [5, 10],
    generateAudio: false,
  });
});

test('empty and simple rates have no redundant details but false audio is an explicit condition', () => {
  expect(needsPricingDetails([])).toBe(false);
  const simple = createPricingRates([
    {
      discounted: false,
      category: 'input' as const,
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'input',
      unit: 'million_tokens',
      priceMicro: '0',
    },
    {
      discounted: false,
      category: 'output' as const,
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'output',
      unit: 'million_tokens',
      priceMicro: '1',
    },
  ]);
  expect(needsPricingDetails(simple)).toBe(false);
  for (const condition of [{ resolution: '2k' }, { durations: [5] }, { generateAudio: false }]) {
    const [rate] = createPricingRates([
      {
        discounted: false,
        category: 'image' as const,
        discount: null,
        durationPrices: [],
        resolution: null,
        durations: [],
        generateAudio: null,
        code: 'image',
        unit: 'image',
        priceMicro: '1',
        ...condition,
      },
    ]);
    expect(hasPricingConditions(rate)).toBe(true);
    expect(needsPricingDetails([rate])).toBe(true);
  }
  expect(
    needsPricingDetails(
      createPricingRates([
        {
          discounted: false,
          category: 'image' as const,
          discount: null,
          durationPrices: [],
          resolution: null,
          durations: [],
          generateAudio: null,
          code: 'a',
          unit: 'image',
          priceMicro: '1',
        },
        {
          discounted: false,
          category: 'image' as const,
          discount: null,
          durationPrices: [],
          resolution: null,
          durations: [],
          generateAudio: null,
          code: 'b',
          unit: 'image',
          priceMicro: '1',
        },
      ]),
    ),
  ).toBe(true);
});
