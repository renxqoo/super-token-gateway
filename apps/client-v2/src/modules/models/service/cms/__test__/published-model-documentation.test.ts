import { expect, test } from 'vitest';
import { ContentReadError } from '../../../../../lib/content/server';
import { publishedModelFixture, publishedParameterReferenceFixture } from '../../../testing';
import { parsePublishedModel } from '../parse-published-model.server';
function publication() {
  return { ...publishedModelFixture(), parameterReference: publishedParameterReferenceFixture() };
}
function parse(value: unknown) {
  return parsePublishedModel(value, { locale: 'en', slug: 'demo-orion-text-v1' });
}
test('a missing native parameterReference cannot silently drop declared material', () => {
  const model = publication();
  Reflect.deleteProperty(model, 'parameterReference');
  expect(() => parse(model)).toThrow(ContentReadError);
});
test('an explicit null reference leaves the model and standalone showcase usable', () => {
  const model = parse(publishedModelFixture());
  expect(model.documentation).toBeNull();
  expect(model.showcase).toHaveLength(1);
});
test('native parameter fields, scenarios and canonical identity map into the existing editor', () => {
  const model = parse(publication());
  expect(model.modelId).toBe('local-demo/demo-orion-text-v1');
  expect(model.documentation?.playground.fields.map((field) => field.name)).toEqual([
    'prompt',
    'count',
  ]);
  expect(model.documentation?.variants[0]).toMatchObject({
    key: 'standard',
    modelId: model.modelId,
  });
  expect(model.documentation?.slug).toBe(model.slug);
  expect(model.documentation?.examples[0]).toMatchObject({
    variantKey: 'standard',
    settings: { prompt: 'A calm ocean', count: 1 },
  });
});
test.each([
  { fields: null },
  { fields: [{ name: 'supplier', label: 'Supplier', type: 'function' }] },
  { scenarios: [{ key: 'standard', title: 'Standard', values: { unknown: true } }] },
  { defaultScenarioKey: 'missing' },
  { scenarios: [{ key: 'standard', title: 'Standard', values: { prompt: '' } }] },
])('invalid native reference data %j rejects the whole detail', (change) => {
  const model = publication();
  expect(() =>
    parse({ ...model, parameterReference: { ...model.parameterReference, ...change } }),
  ).toThrow(ContentReadError);
});
test('duplicate scenarios are not accepted as ambiguous editor input', () => {
  const model = publication();
  model.parameterReference.scenarios.push(structuredClone(model.parameterReference.scenarios[0]));
  expect(() => parse(model)).toThrow(ContentReadError);
});
test('a reference with only base fields has no fabricated named scenario', () => {
  const model = publication();
  Object.assign(model.parameterReference, { scenarios: [], defaultScenarioKey: null });
  const { documentation } = parse(model);
  expect(documentation?.variants).toEqual([]);
  expect(documentation?.defaultVariantKey).toBe('');
});
test('scenario input constraints are validated against native fields and preset values', () => {
  const model = publication();
  Object.assign(model.parameterReference.scenarios[0], {
    inputConstraints: [{ field: 'count', min: 2, max: 3 }],
  });
  expect(() => parse(model)).toThrow(ContentReadError);
  model.parameterReference.scenarios[0].values.count = 2;
  expect(parse(model).documentation?.variants[0]?.inputConstraints).toEqual([
    { field: 'count', min: 2, max: 3 },
  ]);
});

test('native structured scenario values retain arrays, null children and JSON primitive types', () => {
  const model = publication();
  model.parameterReference.fields = [model.parameterReference.fields[0]];
  const fields: unknown[] = model.parameterReference.fields;
  fields.push({
    name: 'metadata',
    label: 'Metadata',
    type: 'object',
    required: false,
    defaultValue: { nested: [null, false, 0, { label: 'hello' }] },
  });
  Object.assign(model.parameterReference.scenarios[0].values, {
    metadata: { nested: [null, false, 0, { label: 'hello' }] },
  });
  Reflect.deleteProperty(model.parameterReference.scenarios[0].values, 'count');
  expect(parse(model).documentation?.examples[0]?.settings.metadata).toEqual({
    nested: [null, false, 0, { label: 'hello' }],
  });
});
test.each([null, undefined, () => 'secret', NaN])(
  'invalid native top-level parameter value %j cannot become a request preset',
  (value) => {
    const model = publication();
    Object.assign(model.parameterReference.scenarios[0].values, { prompt: value });
    expect(() => parse(model)).toThrow(ContentReadError);
  },
);

test('native null parameter metadata is unconfigured while null preset input still fails', () => {
  const model = publication();
  Object.assign(model.parameterReference.fields[0], {
    description: null,
    placeholder: null,
    defaultValue: null,
    min: null,
    max: null,
    step: null,
  });
  Object.assign(model.parameterReference.scenarios[0], {
    description: null,
    inputConstraints: [
      {
        id: '00000000-0000-4000-8000-000000000901',
        field: 'count',
        required: null,
        min: null,
        max: null,
        allowedValues: null,
      },
    ],
  });
  expect(parse(model).documentation?.variants[0]?.inputConstraints).toEqual([{ field: 'count' }]);
  Object.assign(model.parameterReference.scenarios[0].values, { prompt: null });
  expect(() => parse(model)).toThrow(ContentReadError);
});

test.each([
  { fields: [{ id: '00000000-0000-4000-8000-000000000701' }], scenarios: [] },
  { fields: [], scenarios: [{ key: 'draft', title: 'Draft', values: [] }] },
])(
  'regression: an unfinished parameter reference does not hide the rest of a model preview: %j',
  (reference) => {
    const source = publishedModelFixture();
    source.parameterReference = reference;
    expect(() => parse(source)).toThrow(ContentReadError);
    const model = parsePublishedModel(
      { ...source, translations: [] },
      {
        locale: 'en',
        slug: 'demo-orion-text-v1',
        preview: true,
      },
    );
    expect(model.name).toBe('Local Demo Orion');
    expect(model.documentation).toBeNull();
    expect(model.showcase).toHaveLength(1);
  },
);
