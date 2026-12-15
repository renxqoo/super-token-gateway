import { videoSecondDisplay } from '../../../testing/video-quote';

import { expect, test } from 'vitest';
import { parseModelCatalogDetail } from '../read-model-catalog.server';

function quote() {
  return {
    version: 2,
    currency: 'USD',
    group: 'default',
    usage_fields: [
      { key: 'duration', unit: 'second', unit_quantity: '1' },
      { key: 'input_duration', unit: 'second', unit_quantity: '1' },
    ],
    condition_fields: [{ key: 'resolution', values: ['480p', '720p'] }],
    rows: [
      { when: { resolution: '480p' }, base_price_usd: '0', prices: { duration: '0.05' } },
      {
        when: { resolution: '720p' },
        base_price_usd: '0',
        prices: { duration: '0.1', input_duration: '0.1' },
      },
    ],
    examples: [],
  };
}

function video(pricing: unknown, task_model?: unknown) {
  return parseModelCatalogDetail({
    data: {
      group_ratio: { default: 0.5 },
      model: {
        model_name: 'fixture/video',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai-video'],
        pricing,
        task_model,
      },
    },
  });
}

test('regression: a dual-meter video publishes the lowest billed second rate for the directory', () => {
  expect(video({ display: quote() })).toMatchObject({
    pricingStatus: 'available',
    directoryPrice: {
      kind: 'details',
      discount: null,
      minimum: { priceCredits: '5', unit: 'second', unitQuantity: '1' },
    },
    videoQuote: {
      rows: [
        { fees: [{ key: 'duration', priceCredits: '5' }] },
        {
          fees: [
            { key: 'duration', priceCredits: '10' },
            { key: 'input_duration', priceCredits: '10' },
          ],
        },
      ],
    },
  });
});

test('regression: a free configuration does not hide its meter’s lower paid second rate', () => {
  const display = quote();
  const detail = video({
    display: {
      ...display,
      usage_fields: [
        display.usage_fields[0],
        { key: 'extend', unit: 'second', unit_quantity: '1' },
      ],
      rows: [
        { ...display.rows[0], prices: { duration: '0', extend: '0.08' } },
        { ...display.rows[1], prices: { duration: '0.05', extend: '0.09' } },
      ],
    },
  });
  expect(detail.directoryPrice).toMatchObject({
    kind: 'details',
    minimum: { priceCredits: '5', unit: 'second' },
  });
});

test('regression: unknown video display version does not inherit legacy per-second pricing', () => {
  expect(
    video({
      display: { ...quote(), version: 3 },
      rows: [{ code: '720p', unit: 'second', price_micro: '315000' }],
    }),
  ).toMatchObject({ pricingStatus: 'unavailable', rows: [], directoryPrice: null });
});

test('a uniquely bound plugin provides the quote when model pricing is absent', () => {
  const chosen = quote();
  chosen.rows[1].prices.duration = '0.2';
  expect(
    video(
      {
        billing_plugin_variants: [
          { plugin_key: 'other', display: quote() },
          { plugin_key: 'active', display: chosen },
        ],
      },
      { plugin_key: 'active' },
    ).videoQuote?.rows[1].fees[0].priceCredits,
  ).toBe('20');
});

test.each([
  ['no selector', undefined, ['active']],
  ['unmatched selector', { plugin_key: 'other' }, ['active']],
  ['duplicate selector', { plugin_key: 'active' }, ['active', 'active']],
  ['empty selector', { plugin_key: '' }, ['active']],
] as const)('supplier pricing is unavailable with %s', (_, task, keys) => {
  expect(
    video(
      {
        billing_plugin_variants: keys.map((plugin_key) => ({ plugin_key, display: quote() })),
      },
      task,
    ),
  ).toMatchObject({ pricingStatus: 'unavailable', directoryPrice: null });
});

test('an invalid model display cannot be replaced by the otherwise valid binding', () => {
  expect(
    video(
      {
        display: { ...quote(), version: 3 },
        billing_plugin_variants: [{ plugin_key: 'active', display: quote() }],
      },
      { plugin_key: 'active' },
    ),
  ).toMatchObject({ pricingStatus: 'unavailable', directoryPrice: null });
});

test.each([
  [
    'unknown price key',
    [{ when: { resolution: '720p' }, base_price_usd: '0', prices: { missing: '1' } }],
  ],
  ['out-of-domain condition', [{ when: { resolution: '4k' }, base_price_usd: '0', prices: {} }]],
  ['incomplete combination', [{ when: {}, base_price_usd: '0', prices: {} }]],
  ['duplicate combination', [quote().rows[0], quote().rows[0]]],
  [
    'floating point amount',
    [{ when: { resolution: '720p' }, base_price_usd: '0', prices: { duration: 0.1 } }],
  ],
  [
    'negative amount',
    [{ when: { resolution: '720p' }, base_price_usd: '0', prices: { duration: '-0.1' } }],
  ],
])('an invalid v2 quote does not publish a partial rate table with %s', (_, rows) => {
  const detail = video({ display: { ...quote(), rows } });
  expect(detail.videoQuote).toBeUndefined();
  expect(detail.pricingStatus).toBe('unavailable');
});

test.each([
  [
    'incompatible unit quantity',
    { usage_fields: [{ key: 'duration', unit: 'second', unit_quantity: '1000000' }] },
  ],
  ['unknown unit', { usage_fields: [{ key: 'duration', unit: 'minute', unit_quantity: '1' }] }],
  ['duplicate meter', { usage_fields: [quote().usage_fields[0], quote().usage_fields[0]] }],
  [
    'duplicate condition',
    { condition_fields: [quote().condition_fields[0], quote().condition_fields[0]] },
  ],
  ['overlapping keys', { condition_fields: [{ key: 'duration', values: [true] }] }],
  [
    'duplicate enum values',
    { condition_fields: [{ key: 'resolution', values: ['720p', '720p'] }] },
  ],
  ['mixed enum types', { condition_fields: [{ key: 'resolution', values: ['720p', true] }] }],
  ['private group', { group: 'enterprise' }],
])('rejects video display with %s', (_, override) => {
  expect(video({ display: { ...quote(), ...override } }).pricingStatus).toBe('unavailable');
});

test('boolean conditions retain their exact value and base fees are separate from explicit zero usage', () => {
  const detail = video({
    display: {
      ...quote(),
      usage_fields: [{ key: 'provider_units', unit: 'credit', unit_quantity: '1' }],
      condition_fields: [
        {
          key: 'audio',
          values: [false, true],
          labels: { false: { en: 'Silent' } },
        },
      ],
      rows: [
        { when: { audio: false }, base_price_usd: '0.015', prices: { provider_units: '0' } },
        { when: { audio: true }, base_price_usd: '0.02', prices: {} },
      ],
      examples: [
        { label: 'Silent task', facts: { audio: false, provider_units: 5 }, amount_usd: '0.015' },
      ],
    },
  });
  expect(detail.videoQuote).toMatchObject({
    rows: [
      {
        conditions: [{ value: false, valueLabel: { en: 'Silent' } }],
        fees: [
          { unit: 'task', priceCredits: '1.5' },
          { key: 'provider_units', unit: 'credit', priceCredits: '0' },
        ],
      },
      { conditions: [{ value: true }], fees: [{ unit: 'task', priceCredits: '2' }] },
    ],
  });
  expect(detail.summaries).toEqual([]);
});

test.each([
  { key: 'duration', unit: 'second', unit_quantity: '1', unit_label: { en: 'reference second' } },
  { key: 'duration', unit: 'second', unit_quantity: '1' },
  { key: 'duration', unit: 'token', unit_quantity: '1000000' },
  { key: 'duration', unit: 'count', unit_quantity: '1', unit_label: { en: 'video' } },
])('preserves sub-micro $unit prices in the directory without rounding', (field) => {
  const detail = video({
    display: {
      ...quote(),
      usage_fields: [field],
      rows: [
        { when: { resolution: '720p' }, base_price_usd: '0', prices: { duration: '0.0000003' } },
      ],
    },
  });
  expect(detail.videoQuote?.rows[0].fees[0]).toMatchObject({
    unit: field.unit,
    unitQuantity: field.unit_quantity,
    priceCredits: '0.00003',
  });
  expect(detail.directoryPrice).toMatchObject({
    kind: 'details',
    minimum: { priceCredits: '0.00003', unit: field.unit, unitQuantity: field.unit_quantity },
  });
});

test('a second rate takes precedence over lower reference-count amounts', () => {
  const detail = video({
    display: {
      ...quote(),
      usage_fields: [
        { key: 'duration', unit: 'second', unit_quantity: '1' },
        { key: 'image_reference', unit: 'count', unit_quantity: '1', unit_label: { en: 'image' } },
      ],
      rows: [
        {
          when: { resolution: '480p' },
          base_price_usd: '0.01',
          prices: { duration: '0.21', image_reference: '0.05' },
        },
      ],
    },
  });
  expect(detail.directoryPrice).toMatchObject({
    kind: 'details',
    minimum: { priceCredits: '21', unit: 'second' },
  });
});

test.each([
  ['0', '0'],
  ['0.02', '2'],
])('a task-only fee displays %s USD as an exact starting price', (base, credits) => {
  const detail = video({
    display: {
      ...quote(),
      usage_fields: [],
      rows: [{ when: { resolution: '480p' }, base_price_usd: base, prices: {} }],
    },
  });
  expect(detail.directoryPrice).toMatchObject({
    kind: 'details',
    minimum: { priceCredits: credits, unit: 'task' },
  });
});

test.each([
  { currency: 'USD', unit: 'per_second', rates: { price: '0.13' } },
  { currency: 'USD', unit: 'per_million_tokens', rates: { output: '10.7' } },
])('a video with only official reference %j has no confirmed price rows', (official_price) => {
  const detail = video({});
  const entry = parseModelCatalogDetail({
    data: {
      model: {
        model_name: detail.modelName,
        supported_endpoint_types: ['openai-video'],
        enable_groups: ['default'],
        pricing: {},
        official_price,
      },
    },
  });
  expect(entry.pricingStatus).toBe('unavailable');
  expect(entry.priceGroups).toEqual([]);
});

test('an enum value without its own optional label stays serializable', () => {
  const detail = video({
    display: {
      ...quote(),
      condition_fields: [{ key: 'mode', values: ['constructor'], labels: {} }],
      rows: [{ when: { mode: 'constructor' }, base_price_usd: '0.01', prices: {} }],
    },
  });
  expect(detail.videoQuote?.rows[0].conditions).toEqual([
    { key: 'mode', value: 'constructor', label: undefined, valueLabel: undefined },
  ]);
});

test('a valid long resolution label stays in details without leaking into bounded catalog summaries', () => {
  const resolution = '20x'.repeat(41);
  const detail = video({
    display: {
      ...quote(),
      condition_fields: [{ key: 'resolution', values: [resolution] }],
      rows: [{ when: { resolution }, base_price_usd: '0', prices: { duration: '0.01' } }],
    },
  });
  expect(detail.videoQuote?.rows[0].conditions[0].value).toBe(resolution);
  expect(detail.directoryPrice).toMatchObject({ kind: 'details' });
  expect(detail.rows).toEqual([]);
});

test('a flat official second rate cannot be applied to both fees of a dual-meter video', () => {
  const detail = parseModelCatalogDetail({
    data: {
      model: {
        model_name: 'fixture/video',
        supported_endpoint_types: ['openai-video'],
        enable_groups: ['default'],
        official_price: { currency: 'USD', unit: 'per_second', rates: { price: '0.2' } },
        pricing: { display: quote() },
      },
    },
  });
  expect(detail.directoryPrice).toMatchObject({ kind: 'details', discount: null });
  expect(detail.rows).toEqual([]);
  expect(
    detail.priceGroups.flatMap(({ rates }) => rates.map(({ benchmark }) => benchmark)),
  ).toEqual([undefined, undefined, undefined]);
});

test('regression: a bound v2 supplier does not inherit a model-level standard price for the same selling price', () => {
  const standard = { code: '720p', unit: 'second', resolution: '720p', price_micro: '100000' };
  const detail = video(
    {
      rows: [{ ...standard, standard_price_micro: '250000' }],
      billing_plugin_variants: [
        {
          plugin_key: 'selected',
          display: videoSecondDisplay({ '720p': '0.1' }),
          rows: [{ ...standard, standard_price_micro: '400000' }],
        },
      ],
    },
    { plugin_key: 'selected' },
  );
  expect(detail.rows[0]).toMatchObject({
    priceMicro: '100000',
    standardPriceMicro: '400000',
    discount: 0.75,
  });
});

test('regression: multi-meter video has a priced summary for each meter at its own published condition', () => {
  const display = quote();
  display.rows[1].prices = { duration: '0.1', input_duration: '0.05' };
  display.rows[0] = {
    ...display.rows[0],
    prices: { duration: '0.100000000001', input_duration: '0.025' },
  };
  expect(video({ display })).toMatchObject({
    videoQuote: {
      minimums: [
        { fee: { key: 'duration', priceCredits: '10' }, conditions: [{ value: '720p' }] },
        { fee: { key: 'input_duration', priceCredits: '2.5' }, conditions: [{ value: '480p' }] },
      ],
    },
  });
});
