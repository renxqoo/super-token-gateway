import { expect, test } from 'vitest';
import { effectivePlaygroundFields, reconcileVariantInputs } from '../variant-inputs';
import { validatePlaygroundInputs } from '../playground-validation';
import { modelPageFixture } from '../testing/model-page';

function pageWithConstraints() {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'prompt', label: 'Prompt', type: 'text', required: true },
    {
      name: 'resolution',
      label: 'Resolution',
      type: 'select',
      required: true,
      defaultValue: '4K',
      options: ['720p', '1080p', '4K'].map((value) => ({ value, label: value })),
    },
    { name: 'images', label: 'Images', type: 'array', required: false, defaultValue: [], max: 3 },
    {
      name: 'count',
      label: 'Count',
      type: 'number',
      required: true,
      min: 1,
      max: 9,
      step: 2,
      defaultValue: 1,
    },
    {
      name: 'reference',
      label: 'Reference',
      type: 'url',
      required: false,
      defaultValue: 'https://example.com/ref.png',
    },
  ];
  page.variants.push({
    key: 'fast',
    label: 'Fast',
    modelId: 'fast',
    description: '',
    inputConstraints: [
      { field: 'resolution', allowedValues: ['720p', '1080p'] },
      { field: 'images', max: 0 },
      { field: 'count', min: 4, max: 7 },
      { field: 'reference', allowedValues: [] },
    ],
  });
  return page;
}

test('variant changes preserve legal input and repair only incompatible defaults and references', () => {
  const page = pageWithConstraints();
  const values = {
    prompt: 'Keep this prompt',
    resolution: '4K',
    images: ['https://example.com/ref.png'],
    count: 7,
    reference: 'https://example.com/ref.png',
  };
  const next = reconcileVariantInputs(page, values, 'fast');
  expect(next).toEqual({ prompt: 'Keep this prompt', resolution: '720p', images: [], count: 7 });
  expect(validatePlaygroundInputs(page, next, 'fast').ok).toBe(true);
  expect(reconcileVariantInputs(page, { ...next, resolution: '1080p' }, 'fast').resolution).toBe(
    '1080p',
  );
  expect(reconcileVariantInputs(page, next, 'standard')).toEqual(next);
});

test('variant numeric bounds retain the original step anchor', () => {
  const page = pageWithConstraints();
  expect(effectivePlaygroundFields(page, 'fast').find((f) => f.name === 'count')).toMatchObject({
    min: 4,
    max: 7,
    step: 2,
    stepBase: 1,
    defaultValue: 5,
  });
  expect(validatePlaygroundInputs(page, { prompt: 'Keep', count: 4 }, 'fast')).toMatchObject({
    ok: false,
    errors: { count: 'step' },
  });
  expect(validatePlaygroundInputs(page, { prompt: 'Keep', count: 5 }, 'fast').ok).toBe(true);
});

test('empty allowed values reject every supplied value and omit disabled defaults', () => {
  const page = pageWithConstraints();
  for (const reference of ['https://example.com/ref.png', ''])
    expect(validatePlaygroundInputs(page, { prompt: 'Keep', reference }, 'fast').ok).toBe(false);
  expect(validatePlaygroundInputs(page, { prompt: 'Keep' }, 'fast')).toMatchObject({ ok: true });
});
