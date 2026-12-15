import { expect, test } from 'vitest';
import {
  effectivePlaygroundFields,
  reconcileVariantInputs,
  validatePlaygroundInputs,
} from '../index';
import { parseModelPageContent } from '../parse-model-content';
import { modelPageFixture } from '../testing/model-page';

function variantPage() {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'prompt', label: 'Prompt', type: 'text', required: true },
    { name: 'image_url', label: 'Image URL', type: 'url', required: false },
    { name: 'video_url', label: 'Video URL', type: 'url', required: false },
  ];
  page.variants[0].inputConstraints = [
    { field: 'image_url', allowedValues: [] },
    { field: 'video_url', allowedValues: [] },
  ];
  page.variants.push({
    key: 'motion',
    label: 'Motion control',
    modelId: 'provider/motion',
    description: '',
    inputConstraints: [
      { field: 'image_url', required: true },
      { field: 'video_url', required: true },
    ],
  });
  return page;
}

test('motion inputs become required without making them globally required for standard mode', () => {
  const page = parseModelPageContent(variantPage());
  expect(page.variants[1].inputConstraints).toEqual([
    { field: 'image_url', required: true },
    { field: 'video_url', required: true },
  ]);
  const fields = effectivePlaygroundFields(page, 'motion');
  expect(fields.find((field) => field.name === 'image_url')?.required).toBe(true);
  expect(fields.find((field) => field.name === 'video_url')?.required).toBe(true);
  expect(validatePlaygroundInputs(page, { prompt: 'Scene' }, 'motion')).toEqual({
    ok: false,
    errors: { image_url: 'required', video_url: 'required' },
  });
  expect(validatePlaygroundInputs(page, { prompt: 'Scene' }, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: { prompt: 'Scene' },
  });
  expect(page.playground.fields.find((field) => field.name === 'image_url')?.required).toBe(false);
});

test('an explicit false override makes a base-required field optional', () => {
  const page = variantPage();
  page.variants[0].inputConstraints?.push({ field: 'prompt', required: false });
  const parsed = parseModelPageContent(page);
  expect(effectivePlaygroundFields(parsed, 'standard')[0].required).toBe(false);
  expect(validatePlaygroundInputs(parsed, {}, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: {},
  });
  expect(validatePlaygroundInputs(parsed, { prompt: '' }, 'standard').ok).toBe(true);
  expect(validatePlaygroundInputs(parsed, {}, 'motion')).toEqual({
    ok: false,
    errors: { prompt: 'required', image_url: 'required', video_url: 'required' },
  });
});

test('an omitted required override inherits both required and optional base fields', () => {
  const page = variantPage();
  page.variants[1].inputConstraints = [{ field: 'prompt' }, { field: 'image_url' }];
  const parsed = parseModelPageContent(page);
  const fields = effectivePlaygroundFields(parsed, 'motion');
  expect(fields.find((field) => field.name === 'prompt')?.required).toBe(true);
  expect(fields.find((field) => field.name === 'image_url')?.required).toBe(false);
  expect(validatePlaygroundInputs(parsed, {}, 'motion')).toEqual({
    ok: false,
    errors: { prompt: 'required' },
  });
});

test.each([null, 'true', 'false', 0, 1, {}, []])(
  'a non-boolean required override %j is rejected during public projection',
  (required) => {
    const page = variantPage();
    Object.assign(page.variants[1], { inputConstraints: [{ field: 'image_url', required }] });
    expect(() => parseModelPageContent(page)).toThrow();
  },
);

test.each([
  [false, true],
  [true, true],
  [true, undefined],
] as const)(
  'a field with base required=%s and override=%s cannot be disabled when effectively required',
  (baseRequired, required) => {
    const page = variantPage();
    page.playground.fields[1].required = baseRequired;
    page.variants[0].inputConstraints = [{ field: 'image_url', required, allowedValues: [] }];
    expect(() => parseModelPageContent(page)).toThrow();
  },
);

test('required overrides reject an empty numeric step intersection while optional inputs may be omitted', () => {
  const page = variantPage();
  page.playground.fields = [
    {
      name: 'count',
      label: 'Count',
      type: 'number',
      required: false,
      min: 0,
      max: 6,
      step: 3,
    },
  ];
  page.variants[0].inputConstraints = [{ field: 'count', required: true, min: 1, max: 2 }];
  page.variants[1].inputConstraints = [];
  expect(() => parseModelPageContent(page)).toThrow('Empty CMS variant numeric intersection');
  page.variants[0].inputConstraints[0].required = false;
  const parsed = parseModelPageContent(page);
  expect(validatePlaygroundInputs(parsed, {}, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: {},
  });
});

test.each(['array', 'object'] as const)(
  'a required override rejects a zero-capacity %s while false permits the empty value',
  (type) => {
    const page = variantPage();
    page.playground.fields = [{ name: 'references', label: 'References', type, required: false }];
    page.variants[0].inputConstraints = [{ field: 'references', required: true, max: 0 }];
    page.variants[1].inputConstraints = [];
    expect(() => parseModelPageContent(page)).toThrow();
    page.playground.fields[0].required = true;
    page.variants[0].inputConstraints[0].required = false;
    const parsed = parseModelPageContent(page);
    expect(validatePlaygroundInputs(parsed, {}, 'standard').ok).toBe(true);
    const empty = type === 'array' ? [] : {};
    expect(validatePlaygroundInputs(parsed, { references: empty }, 'standard').ok).toBe(true);
  },
);

test('false required overrides permit disabling base-required choices without retaining defaults', () => {
  const page = variantPage();
  page.playground.fields = [
    {
      name: 'quality',
      label: 'Quality',
      type: 'select',
      required: true,
      defaultValue: 'high',
      options: [{ label: 'High', value: 'high' }],
    },
  ];
  page.variants[0].inputConstraints = [{ field: 'quality', required: false, allowedValues: [] }];
  page.variants[1].inputConstraints = [];
  const parsed = parseModelPageContent(page);
  expect(validatePlaygroundInputs(parsed, {}, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: {},
  });
  expect(reconcileVariantInputs(parsed, { quality: 'high' }, 'standard')).toEqual({});
  expect(validatePlaygroundInputs(parsed, { quality: 'high' }, 'standard')).toEqual({
    ok: false,
    errors: { quality: 'option' },
  });
});

test('switching from motion to standard removes disabled fields and returning exposes missing required inputs', () => {
  const page = parseModelPageContent(variantPage());
  const inputs = {
    prompt: 'Scene',
    image_url: 'https://cdn.public.com/image.png',
    video_url: 'https://cdn.public.com/video.mp4',
  };
  expect(validatePlaygroundInputs(page, inputs, 'motion').ok).toBe(true);
  const standard = reconcileVariantInputs(page, inputs, 'standard');
  expect(standard).toEqual({ prompt: 'Scene' });
  const motion = reconcileVariantInputs(page, standard, 'motion');
  expect(motion).toEqual({ prompt: 'Scene' });
  expect(validatePlaygroundInputs(page, motion, 'motion')).toEqual({
    ok: false,
    errors: { image_url: 'required', video_url: 'required' },
  });
});
