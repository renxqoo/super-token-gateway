import { expect, test } from 'vitest';
import { projectCatalogModel } from '../catalog-projection.server';

const base = {
  model_name: 'studio/image',
  enable_groups: ['default'],
  supported_endpoint_types: ['image-generation'],
};

const imageUsage = [
  { key: 'image_count', unit: 'count', unit_quantity: '1' },
  { key: 'input_image_count', unit: 'count', unit_quantity: '1' },
];

test('image detail keeps generated and reference image fees while the directory uses the generated image price', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      generation_capabilities: { version: 1, visual: { kind: 'image' } },
      supported_endpoint_types: ['openai'],
      official_price: { currency: 'USD', unit: 'per_image', rates: { price: '0.1' } },
      pricing: {
        display: {
          version: 2,
          currency: 'USD',
          group: 'default',
          usage_fields: imageUsage,
          condition_fields: [{ key: 'resolution', values: ['3K'] }],
          rows: [
            {
              when: { resolution: '3K' },
              base_price_usd: '0',
              prices: { image_count: '0.071', input_image_count: '0.0072' },
            },
          ],
          examples: [],
        },
      },
    },
    { group_ratio: { default: 2 } },
  );
  expect(detail.kind).toBe('image');
  expect(detail.mediaGeneration).toBeNull();
  expect(detail.directoryPrice).toMatchObject({
    kind: 'single',
    rate: { priceMicro: '71000', resolution: '3K' },
  });
  expect(detail.priceGroups).toMatchObject([
    {
      conditions: [{ key: 'resolution', value: '3K' }],
      rates: [
        {
          key: 'image_count',
          unit: 'image',
          unitQuantity: '1',
          priceCredits: '7.1',
          benchmark: undefined,
        },
        { key: 'input_image_count', unit: 'image', unitQuantity: '1', priceCredits: '0.72' },
      ],
    },
  ]);
});

test('a generated image rate below micro precision still sets the directory start price', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      pricing: {
        display: {
          version: 2,
          currency: 'USD',
          group: 'default',
          usage_fields: imageUsage,
          condition_fields: [{ key: 'resolution', values: ['1K', '4K'] }],
          rows: [
            {
              when: { resolution: '1K' },
              base_price_usd: '0',
              prices: { image_count: '0.00000003' },
            },
            { when: { resolution: '4K' }, base_price_usd: '0', prices: { image_count: '0.04' } },
          ],
          examples: [],
        },
      },
    },
    {},
  );
  expect(detail.directoryPrice).toMatchObject({
    kind: 'details',
    minimum: { priceCredits: '0.000003' },
  });
  expect(detail.priceGroups[0].rates[0].priceCredits).toBe('0.000003');
});

test('audio per-request rate can present a same-unit equal market price without a discount', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      model_name: 'music/generate',
      supported_endpoint_types: ['audio-generation'],
      generation_capabilities: { version: 1, audio: { operations: ['music'], maxPrompt: 200 } },
      official_price: { currency: 'USD', unit: 'per_request', rates: { price: '0.06' } },
      pricing: {
        display: {
          version: 2,
          currency: 'USD',
          group: 'default',
          usage_fields: [{ key: 'requests', unit: 'count', unit_quantity: '1' }],
          condition_fields: [],
          rows: [{ when: {}, base_price_usd: '0', prices: { requests: '0.06' } }],
          examples: [],
        },
      },
    },
    {},
  );
  expect(detail.pricingStatus).toBe('available');
  expect(detail.directoryPrice).toMatchObject({ kind: 'details', minimum: { priceCredits: '6' } });
  expect(detail.priceGroups[0].rates[0]).toMatchObject({
    key: 'requests',
    unit: 'count',
    priceCredits: '6',
    benchmark: { kind: 'official', priceCredits: '6', discount: 0, strike: false },
  });
});

test('provider-dependent cache rates do not inherit the model-level fee', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      model_name: 'model/text',
      supported_endpoint_types: ['openai'],
      pricing: {
        mode: 'tiered_expr',
        billing_expr: 'tier("base", p*2+c*4+cr*0.2)',
        billing_plugin_variants: [
          {
            mode: 'tiered_expr',
            billing_expr: 'tier("base", p*2+c*4+cr*0.1)',
          },
        ],
      },
    },
    { group_ratio: { default: 1 } },
  );
  expect(detail.priceGroups[0].rates.map(({ key, priceCredits }) => [key, priceCredits])).toEqual([
    ['input', '200'],
    ['output', '400'],
  ]);
});

test('flat text pricing shows the official cache-read rate without borrowing it for cache writes', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      model_name: 'gemini-4-argon',
      supported_endpoint_types: ['openai'],
      official_price: {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '2', output: '10', cache_read: '0.1' },
      },
      pricing: { mode: 'tiered_expr', billing_expr: 'tier("base", p*0.8+c*4+cr*0.04+cc*1)' },
    },
    { group_ratio: { default: 1 } },
  );
  const [{ rates }] = detail.priceGroups;
  expect(rates.find(({ key }) => key === 'cr')).toMatchObject({
    priceCredits: '4',
    benchmark: { kind: 'official', priceCredits: '10', discount: 0.6, strike: true },
  });
  const cacheWrite = rates.find(({ key }) => key === 'cc');
  expect(cacheWrite?.priceCredits).toBe('100');
  expect(cacheWrite).not.toHaveProperty('benchmark');
});

test('a published short-context cache price appears when the long-context cache price is unknown', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      model_name: 'gpt-6-sol',
      supported_endpoint_types: ['openai'],
      official_price: {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '2', output: '10', cache_read: '0.2' },
      },
      pricing: {
        mode: 'tiered_expr',
        billing_expr:
          'len <= 272000 ? tier("base", p*1+c*5+cr*0.1) : tier("long", p*2+c*7.5+cr*0.2)',
      },
    },
    { group_ratio: { default: 1 } },
  );
  const [short, long] = detail.priceGroups.map(({ rates }) =>
    rates.find(({ key }) => key === 'cr'),
  );
  expect(short?.benchmark).toEqual({
    kind: 'official',
    priceCredits: '20',
    discount: 0.5,
    strike: true,
  });
  expect(long?.priceCredits).toBe('20');
  expect(long).not.toHaveProperty('benchmark');
});

test('Grok 4.7 shows both context tiers with corresponding official input, output and cache rates', () => {
  const detail = projectCatalogModel(
    {
      ...base,
      model_name: 'grok-4.7',
      supported_endpoint_types: ['openai'],
      official_price: {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '2', output: '6', cache_read: '0.5' },
      },
      pricing: {
        mode: 'tiered_expr',
        billing_expr: 'len >= 200000 ? tier("long", p*4+c*12+cr*1) : tier("base", p*2+c*6+cr*0.5)',
      },
    },
    { group_ratio: { default: 1 } },
  );
  expect(detail.priceGroups.map(({ contextRange }) => contextRange)).toEqual([
    { minExclusive: 0, maxInclusive: 199999 },
    { minExclusive: 199999 },
  ]);
  expect(
    detail.priceGroups.map(({ rates }) =>
      rates.map(({ priceCredits, benchmark }) => [
        priceCredits,
        benchmark?.priceCredits,
        benchmark?.discount,
        benchmark?.strike,
      ]),
    ),
  ).toEqual([
    [
      ['200', '200', 0, false],
      ['600', '600', 0, false],
      ['50', '50', 0, false],
    ],
    [
      ['400', '400', 0, false],
      ['1200', '1200', 0, false],
      ['100', '100', 0, false],
    ],
  ]);
});
