import { expect, test } from 'vitest';
import { validatePlaygroundInputs } from '../playground-validation';
import { modelPageFixture } from '../testing/model-page';
import type { PlaygroundFieldType } from '../model-page-types';

test.each(['number', 'boolean', 'array', 'object'] as const)(
  'optional %s rejects explicit blank strings instead of emitting a schema-invalid value',
  (type) => {
    const page = modelPageFixture();
    page.playground.fields = [{ name: 'input', label: 'Input', type, required: false }];
    expect(validatePlaygroundInputs(page, { input: '' }, 'standard')).toEqual({
      ok: false,
      errors: { input: 'type' },
    });
    expect(validatePlaygroundInputs(page, {}, 'standard')).toEqual({
      ok: true,
      variantKey: 'standard',
      inputs: {},
    });
  },
);

test.each([
  'text',
  'textarea',
  'number',
  'boolean',
  'array',
  'object',
  'url',
  'select',
] satisfies PlaygroundFieldType[])(
  'optional %s rejects top-level null when its schema does not include null',
  (type) => {
    const page = modelPageFixture();
    page.playground.fields = [
      {
        name: 'input',
        label: 'Input',
        type,
        required: false,
        options: [{ label: 'Standard', value: 'standard' }],
      },
    ];
    expect(validatePlaygroundInputs(page, { input: null }, 'standard')).toEqual({
      ok: false,
      errors: { input: 'type' },
    });
  },
);

test('optional free text keeps legal empty strings while empty enum and URL inputs fail', () => {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'text', label: 'Text', type: 'text', required: false },
    {
      name: 'choice',
      label: 'Choice',
      type: 'select',
      required: false,
      options: [{ label: 'Standard', value: 'standard' }],
    },
    { name: 'url', label: 'URL', type: 'url', required: false },
  ];
  expect(validatePlaygroundInputs(page, { text: '' }, 'standard')).toEqual({
    ok: true,
    variantKey: 'standard',
    inputs: { text: '' },
  });
  expect(validatePlaygroundInputs(page, { choice: '', url: '  ' }, 'standard')).toEqual({
    ok: false,
    errors: { choice: 'option', url: 'url' },
  });
});
