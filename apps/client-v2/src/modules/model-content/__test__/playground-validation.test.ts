import { expect, test } from 'vitest';
import { validatePlaygroundInputs } from '../playground-validation';
import { modelPageFixture } from '../testing/model-page';

test('reserved .invalid reference domains are rejected consistently with CMS validation', () => {
  for (const reference of [
    'https://assets.invalid/image.png',
    'https://nested.assets.invalid/image.png',
  ]) {
    expect(
      validatePlaygroundInputs(modelPageFixture(), { prompt: 'Example', reference }, 'standard'),
    ).toEqual({ ok: false, errors: { reference: 'url' } });
  }
  expect(
    validatePlaygroundInputs(
      modelPageFixture(),
      {
        prompt: 'Example',
        reference: 'https://images.public.com/image.png',
      },
      'standard',
    ).ok,
  ).toBe(true);
});

test('optional whitespace-only API reference URLs are rejected to match the URI schema', () => {
  const result = validatePlaygroundInputs(
    modelPageFixture(),
    {
      prompt: 'Example',
      reference: ' \t\n ',
    },
    'standard',
  );
  expect(result).toEqual({
    ok: false,
    errors: { reference: 'url' },
  });
});

test('required whitespace-only reference URLs still report a required field error', () => {
  const page = modelPageFixture();
  page.playground.fields = [{ name: 'reference', label: 'Reference', type: 'url', required: true }];
  expect(validatePlaygroundInputs(page, { reference: ' \t ' }, 'standard')).toEqual({
    ok: false,
    errors: { reference: 'required' },
  });
});

test('emoji inputs count Unicode characters rather than rejecting valid strings at half the documented limit', () => {
  const page = modelPageFixture();
  expect(validatePlaygroundInputs(page, { prompt: '🎨'.repeat(12000) }, 'standard').ok).toBe(true);
  expect(validatePlaygroundInputs(page, { prompt: '🎨'.repeat(12001) }, 'standard')).toEqual({
    ok: false,
    errors: { prompt: 'range' },
  });
  expect(validatePlaygroundInputs(page, { prompt: '字'.repeat(12000) }, 'standard').ok).toBe(true);
  expect(validatePlaygroundInputs(page, { prompt: '字'.repeat(12001) }, 'standard').ok).toBe(false);
});

test('structured model inputs retain nested JSON instead of rejecting every array and object', () => {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'messages', label: 'Messages', type: 'array', required: true },
    { name: 'response_format', label: 'Response format', type: 'object', required: false },
  ];
  const inputs = {
    messages: [{ role: 'user', content: ['Hello', null, 0, false] }],
    response_format: { type: 'json_object' },
  };
  expect(validatePlaygroundInputs(page, inputs, 'standard')).toEqual({
    ok: true,
    inputs,
    variantKey: 'standard',
  });
});
