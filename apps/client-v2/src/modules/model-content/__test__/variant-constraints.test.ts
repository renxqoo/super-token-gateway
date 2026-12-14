import { expect, test } from 'vitest';
import { validatePlaygroundInputs } from '../playground-validation';
import { parseModelPageContent } from '../parse-model-content';
import { modelPageFixture } from '../testing/model-page';

function constrainedPage() {
  const page = modelPageFixture();
  page.playground.fields = [
    { name: 'prompt', label: 'Prompt', type: 'textarea', required: true },
    {
      name: 'resolution',
      label: 'Resolution',
      type: 'select',
      required: true,
      defaultValue: '4K',
      options: ['720p', '1080p', '4K'].map((value) => ({ label: value, value })),
    },
    { name: 'images', label: 'Images', type: 'array', required: false, defaultValue: [], max: 3 },
  ];
  page.examples[0].settings = { resolution: '1080p' };
  page.variants.push(
    { key: 'fast', label: 'Fast', modelId: 'fast', description: '' },
    { key: 'lite', label: 'Lite', modelId: 'lite', description: '' },
  );
  Object.assign(page.variants[1], {
    inputConstraints: [{ field: 'resolution', allowedValues: ['720p', '1080p'] }],
  });
  Object.assign(page.variants[2], { inputConstraints: [{ field: 'images', max: 0 }] });
  return page;
}

test('Fast must reject Standard-only 4K, while Standard still accepts it', () => {
  const page = constrainedPage();
  expect(validatePlaygroundInputs(page, { prompt: 'Scene', resolution: '4K' }, 'fast')).toEqual({
    ok: false,
    errors: { resolution: 'option' },
  });
  expect(validatePlaygroundInputs(page, { prompt: 'Scene', resolution: '4K' }, 'standard').ok).toBe(
    true,
  );
});

test('Lite must reject any reference images while accepting its empty-array default', () => {
  const page = constrainedPage();
  expect(
    validatePlaygroundInputs(
      page,
      { prompt: 'Scene', images: ['https://example.com/a.png'] },
      'lite',
    ),
  ).toEqual({ ok: false, errors: { images: 'range' } });
  expect(validatePlaygroundInputs(page, { prompt: 'Scene' }, 'lite').ok).toBe(true);
});

test('published parsing must reject unknown constraint fields instead of discarding constraints', () => {
  const page = constrainedPage();
  Object.assign(page.variants[1], {
    inputConstraints: [{ field: 'unknown', allowedValues: ['x'] }],
  });
  expect(() => parseModelPageContent(page)).toThrow();
});

test('variant parser rejects duplicate, malformed, contradictory and unusable constraints', () => {
  const bad = [
    [{ field: 'images', allowedValues: [[]] }],
    [{ field: 'images', max: 0.5 }],
    [{ field: 'resolution', allowedValues: [] }],
    [{ field: 'resolution', allowedValues: ['8K'] }],
    [{ field: 'resolution', unknown: true }],
    [{ field: 'images', min: 2, max: 1 }],
    [
      { field: 'images', max: 0 },
      { field: 'images', max: 1 },
    ],
    [{ field: 'resolution', allowedValues: ['720p', '720p'] }],
  ];
  for (const inputConstraints of bad) {
    const page = constrainedPage();
    Object.assign(page.variants[1], { inputConstraints });
    expect(() => parseModelPageContent(page), JSON.stringify(inputConstraints)).toThrow();
  }
});

test('variant constraints survive projection and produce a legal variant default', () => {
  const parsed = parseModelPageContent(constrainedPage());
  expect(parsed.variants[1].inputConstraints).toEqual([
    { field: 'resolution', allowedValues: ['720p', '1080p'] },
  ]);
  expect(validatePlaygroundInputs(parsed, { prompt: 'Scene' }, 'fast')).toMatchObject({
    ok: true,
    inputs: { resolution: '720p' },
  });
});
