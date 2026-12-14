import { videoSecondDisplay } from '../../../testing/video-quote';
import { afterEach, expect, test, vi } from 'vitest';
import { readModelCatalog } from '../../../server';
import { parseModelCatalogDetail } from '../read-model-catalog.server';
function envelope(pricing: unknown = { mode: 'ratio', model_ratio: 1.5, completion_ratio: 4 }) {
  return {
    data: {
      model: {
        model_name: 'vendor/model',
        display_name: 'Display model',
        enable_groups: ['default'],
        supported_endpoint_types: ['openai'],
        pricing,
      },
      group_ratio: { default: 0.5 },
    },
  };
}
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
test('new catalog retains slash identifier and deployment prefix without inventing limits or revision', async () => {
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://api.example/gateway-test');
  const fetcher = vi.fn().mockResolvedValue(Response.json(envelope()));
  vi.stubGlobal('fetch', fetcher);
  const result = await readModelCatalog('vendor/model');
  expect(String(fetcher.mock.calls[0]?.[0])).toBe(
    'https://api.example/gateway-test/oneaster/v1/model-catalog/detail?model=vendor%2Fmodel',
  );
  expect(result).toMatchObject({
    status: 'available',
    detail: {
      modelName: 'vendor/model',
      textQuote: { inputPricePerMillion: '750000', outputPricePerMillion: '3000000' },
    },
  });
  expect(JSON.stringify(result)).not.toMatch(/priceVersion|inputLimit|outputLimit/);
});
test('simple native token expression displays configured effective quotes', () => {
  expect(
    parseModelCatalogDetail(
      envelope({ mode: 'tiered_expr', billing_expr: 'tier("base", p * 3 + c * 15)' }),
    ).rows.map((row) => row.priceMicro),
  ).toEqual(['1500000', '7500000']);
});
test('regression: undeclared 1.5K never inherits the fallback 4K image price', () => {
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr:
      'u("resolution") == "1K" ? tier("1K", u("image_count") * 0.015) : u("resolution") == "2K" ? tier("2K", u("image_count") * 0.025) : tier("4K", u("image_count") * 0.04)',
    billing_usage_schema: {
      image_count: { unit: 'count' },
      resolution: { enum: ['1K', '1.5K', '2K', '4K'] },
    },
  });
  value.data.model.supported_endpoint_types = ['image-generation'];
  value.data.group_ratio.default = 1;
  expect(parseModelCatalogDetail(value).rows).toMatchObject([
    {
      durations: [],
      generateAudio: null,
      code: '1K',
      unit: 'image',
      resolution: '1K',
      priceMicro: '15000',
    },
    {
      durations: [],
      generateAudio: null,
      code: '2K',
      unit: 'image',
      resolution: '2K',
      priceMicro: '25000',
    },
    {
      durations: [],
      generateAudio: null,
      code: '4K',
      unit: 'image',
      resolution: '4K',
      priceMicro: '40000',
    },
  ]);
});
test('video summary uses only resolutions with published v2 price rows', () => {
  const display = videoSecondDisplay({ '480p': '0.14', '720p': '0.315' });
  display.condition_fields[0].values.push('1080p');
  const value = envelope({ display });
  value.data.model.supported_endpoint_types = ['openai-video'];
  const detail = parseModelCatalogDetail(value);
  expect(detail.rows.map(({ resolution, priceMicro }) => [resolution, priceMicro])).toEqual([
    ['480p', '140000'],
    ['720p', '315000'],
  ]);
  expect(detail.directoryPrice).toMatchObject({
    kind: 'single',
    rate: { resolution: '480p', priceMicro: '140000' },
  });
});
test('mismatched resolution branches cannot be advertised as flat catalog prices', () => {
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr:
      'u("resolution") == "1K" ? tier("2K", u("image_count") * 0.015) : tier("4K", u("image_count") * 0.04)',
    billing_usage_schema: {
      image_count: { unit: 'count' },
      resolution: { enum: ['1K', '2K', '4K'] },
    },
  });
  value.data.model.supported_endpoint_types = ['image-generation'];
  expect(parseModelCatalogDetail(value).rows).toEqual([]);
});
test.each([
  ['tier("standard", p * 2 + c * 10 + cr * 0.1 + cc * 2.5 + cc1h * 4)', '1000000', '5000000'],
  ['v1:tier("standard", p * 5 + c * 25 + cr * 0.5 + cc * 6.25 + cc1h * 10)', '2500000', '12500000'],
  ['tier("standard", p * 1 + c * 5 + cr * 0.1 + cc * 1.25 + cc1h * 2)', '500000', '2500000'],
  ['tier("standard", p * 0 + c * 0 + cr * 0 + cc * 0 + cc12h * 0)', '0', '0'],
])(
  'Claude cache pricing no longer hides the configured input and output rates: %s',
  (billing_expr, input, output) => {
    const detail = parseModelCatalogDetail(envelope({ mode: 'tiered_expr', billing_expr }));
    expect(detail.rows.map((row) => [row.code, row.priceMicro])).toEqual([
      ['input', input],
      ['output', output],
    ]);
    expect(detail.textQuote).toMatchObject({
      inputPricePerMillion: input,
      outputPricePerMillion: output,
    });
  },
);
test.each([
  'tier("standard", p * 2 + c * 10 + cr * -0.1)',
  'tier("standard", p * 2 + c * 10 + cr * 0.1 + cr * 0.2)',
  'tier("standard", p * 2 + c * 10 + p * 3)',
  'tier("standard", p * 2 + c * 10 + cr * 0.1) * 2',
  'tier("standard", p * 2 + c * 10 + cr * 0.1) + fixed(1)',
  'tier("standard", p * 2 + c * 10 + cr * (0.1 + 1))',
  'tier("standard", p * 2 + c * 10 + img * 0.1)',
  'tier("standard", p * 2 + c * 10 + cr * 0.0000001)',
  'v2:tier("standard", p * 2 + c * 10 + cr * 0.1)',
  'tier("standard", p * 2 + c * 10 + cr * Infinity)',
  'tier("standard", p * 2 + c * 10 + 1)',
  'tier("standard", p * 2 + c * 10 ++ cr * 0.1)',
  'tier("standard", p * 2 + c * 10 + cr * 0.1 +)',
  'tier("standard", p * 2 + c * 10 cr * 0.1)',
])(
  'unsafe or conditional cache expressions cannot be advertised as a flat quote: %s',
  (billing_expr) => {
    expect(parseModelCatalogDetail(envelope({ mode: 'tiered_expr', billing_expr })).rows).toEqual(
      [],
    );
  },
);
test('oversized token expressions remain unavailable before price parsing', () => {
  const billing_expr = `tier("${'x'.repeat(8192)}", p * 2 + c * 10)`;
  expect(parseModelCatalogDetail(envelope({ mode: 'tiered_expr', billing_expr })).rows).toEqual([]);
});
test.each([
  { mode: 'tiered_expr', billing_expr: 'len > 100 ? tier("long", p * 6) : tier("short", p * 3)' },
  { mode: 'ratio', model_ratio: 2 },
  { mode: 'per_request', model_price: 0.1 },
])('unsupported or incomplete pricing does not fabricate rows %j', (pricing) => {
  expect(parseModelCatalogDetail(envelope(pricing)).rows).toEqual([]);
});
test('explicit default group retains its configured quote when another group differs', () => {
  const value = envelope();
  value.data.model.enable_groups = ['default', 'vip'];
  Object.assign(value.data.group_ratio, { vip: 0.1 });
  expect(parseModelCatalogDetail(value).rows.map((row) => row.priceMicro)).toEqual([
    '750000',
    '3000000',
  ]);
});

test('deployed one-million quota scale prices ratio one at one USD per million tokens', () => {
  const value = envelope({ mode: 'ratio', model_ratio: 1, completion_ratio: 2 });
  value.data.group_ratio.default = 1;
  expect(parseModelCatalogDetail(value).rows.map((row) => row.priceMicro)).toEqual([
    '1000000',
    '2000000',
  ]);
});
test.each([
  { mode: 'per_request', model_price: 0.034568 },
  { mode: 'tiered_expr', billing_expr: 'tier("image", fixed(0.034568)) * image_count' },
])('flat image quotes preserve configured fractional credit price %j', (pricing) => {
  const value = envelope(pricing);
  value.data.model.supported_endpoint_types = ['image-generation'];
  expect(parseModelCatalogDetail(value).rows).toMatchObject([
    { unit: 'image', priceMicro: '17284' },
  ]);
});

test.each([
  { mode: 'ratio', model_ratio: -1, completion_ratio: 2 },
  { mode: 'ratio', model_ratio: 1e-101, completion_ratio: 2 },
  { mode: 'ratio', model_ratio: 1e-7, completion_ratio: 2 },
  { mode: 'tiered_expr', billing_expr: 'tier("base", p * 0.0000001 + c * 2)' },
])('unrepresentable configured price %j stays unavailable without rounding', (pricing) => {
  expect(parseModelCatalogDetail(envelope(pricing)).rows).toEqual([]);
});
test('catalog without explicit default group configuration does not choose a private group price', () => {
  const value = envelope();
  value.data.model.enable_groups = ['vip'];
  expect(parseModelCatalogDetail(value).rows).toEqual([]);
  value.data.model.enable_groups = ['default'];
  Object.assign(value.data, { group_ratio: null });
  expect(parseModelCatalogDetail(value).rows).toEqual([]);
});
test.each([false, true])(
  'plugin variants can share a displayed rate only with the same configuration %s',
  (same) => {
    const pricing = {
      mode: 'ratio',
      model_ratio: 1,
      completion_ratio: 2,
      billing_plugin_variants: [{ mode: 'ratio', model_ratio: same ? 1 : 3, completion_ratio: 2 }],
    };
    expect(parseModelCatalogDetail(envelope(pricing)).rows.map((row) => row.priceMicro)).toEqual(
      same ? ['500000', '1000000'] : [],
    );
  },
);
test.each([
  { mode: 'per_request', model_price: -1 },
  { mode: 'tiered_expr', billing_expr: 'tier("image", fixed(0.0000001)) * image_count' },
  { mode: 'tiered_expr', billing_expr: 'tier("image", fixed(0.1))' },
])('unsafe image unit or amount %j cannot fabricate a per-image quote', (pricing) => {
  const value = envelope(pricing);
  value.data.model.supported_endpoint_types = ['image-generation'];
  expect(parseModelCatalogDetail(value).rows).toEqual([]);
});
test.each([
  null,
  { model_name: undefined },
  { enable_groups: null },
  { supported_endpoint_types: [1] },
  { pricing: null },
])('malformed model %j cannot be publicly projected', (patch) => {
  const value = envelope();
  Object.assign(value.data, { model: patch === null ? null : { ...value.data.model, ...patch } });
  expect(() => parseModelCatalogDetail(value)).toThrow();
});

test.each(['', ' bad', 'x\ny', 'x'.repeat(129), 123])(
  'invalid native display name %j cannot masquerade as an API identifier',
  (display_name) => {
    const value = envelope();
    Object.assign(value.data.model, { display_name });
    expect(() => parseModelCatalogDetail(value)).toThrow();
  },
);
test('native display name remains distinct from the slash API identifier', () => {
  expect(parseModelCatalogDetail(envelope())).toMatchObject({
    modelName: 'vendor/model',
    displayName: 'Display model',
    textQuote: { id: 'vendor/model' },
  });
});

test('complex video expression cannot be sampled into a guessed flat per-second rate', () => {
  const value = envelope({
    mode: 'tiered_expr',
    billing_expr: 'tier("video", seconds * 0.02 + 0.01)',
    billing_usage_schema: { seconds: { unit: 'second' } },
  });
  value.data.model.supported_endpoint_types = ['openai-video'];
  expect(parseModelCatalogDetail(value).rows).toEqual([]);
});

test('valid 200-byte API identifier fallback display name survives catalog projection', () => {
  const value = envelope();
  const name = `vendor/${'x'.repeat(193)}`;
  value.data.model.model_name = name;
  value.data.model.display_name = name;
  expect(parseModelCatalogDetail(value)).toMatchObject({
    modelName: name,
    displayName: name,
    textQuote: { id: name },
  });
});
test('custom 200-byte display name remains invalid even for a valid long API identifier', () => {
  const value = envelope();
  value.data.model.model_name = `vendor/${'x'.repeat(193)}`;
  value.data.model.display_name = `custom/${'x'.repeat(193)}`;
  expect(() => parseModelCatalogDetail(value)).toThrow();
});

test('native openai-video catalog no longer classifies a video model as text', () => {
  const source = envelope();
  source.data.model.model_name = 'runway';
  source.data.model.supported_endpoint_types = ['openai', 'openai-video'];
  const detail = parseModelCatalogDetail(source);
  expect(detail.kind).toBe('video');
  expect(detail.textQuote).toBeNull();
});

test('billing durations alone do not invent executable video parameters', () => {
  const source = envelope({
    mode: 'tiered_expr',
    billing_expr: 'tier("video", seconds * 0.02)',
    billing_usage_schema: {
      seconds: { unit: 'second' },
      duration: { unit: 'second', enum: [4, 7, 15, '12', -1] },
    },
  });
  source.data.model.supported_endpoint_types = ['openai-video'];
  expect(parseModelCatalogDetail(source).videoDurations).toBeUndefined();
});

test('a generic text catalog entry without the OpenAI endpoint does not advertise chat', () => {
  const value = envelope();
  expect(parseModelCatalogDetail(value).supportsChat).toBe(true);
  value.data.model.supported_endpoint_types = ['audio-transcription'];
  expect(parseModelCatalogDetail(value).supportsChat).toBe(false);
});

test('an invalid explicitly published image unit cannot inherit a recognizable legacy image price', async () => {
  vi.stubEnv('ONEASTER_API_ORIGIN', 'https://api.example');
  const value = envelope({
    mode: 'per_request',
    model_price: 0.05,
    rows: [{ code: 'image', unit: 'count', price_micro: '50000' }],
  });
  value.data.model.supported_endpoint_types = ['image-generation'];
  vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json(value)));
  expect(await readModelCatalog(value.data.model.model_name)).toEqual({ status: 'unavailable' });
});
