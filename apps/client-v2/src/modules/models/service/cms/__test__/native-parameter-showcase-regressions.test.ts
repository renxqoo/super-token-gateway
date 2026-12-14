import { expect, test } from 'vitest';
import { parsePublishedModel } from '../parse-published-model.server';
import { publishedModelFixture, publishedParameterReferenceFixture } from '../../../testing';
import { isRecord } from '../../../../../lib/validation';

function parse(model: unknown) {
  return parsePublishedModel(model, { locale: 'en', slug: 'demo-orion-text-v1' });
}

test('object preset with ordinary user keys bindingId/mediaDocumentId/url must retain object structure', () => {
  const model = publishedModelFixture();
  const reference = publishedParameterReferenceFixture();
  const metadata = {
    bindingId: 'customer-ref',
    mediaDocumentId: 'invoice-1',
    url: 'https://example.com',
    note: 'preserve',
  };
  Object.assign(reference, {
    fields: [
      {
        name: 'metadata',
        label: 'Metadata',
        type: 'object',
        required: true,
        defaultValue: metadata,
      },
    ],
    scenarios: [{ key: 'standard', title: 'Standard', values: { metadata } }],
  });
  model.parameterReference = reference;
  expect(parse(model).documentation?.examples[0]?.settings.metadata).toEqual(metadata);
});

test('a native valid 60000-character text showcase remains usable when parameterReference is present', () => {
  const model = publishedModelFixture();
  const { showcase } = model;
  if (!Array.isArray(showcase) || !isRecord(showcase[0])) throw new Error('Missing text showcase');
  Object.assign(showcase[0], {
    mediaType: 'text',
    media: null,
    poster: null,
    outputText: 'x'.repeat(60000),
  });
  expect(parse(model).showcase[0]?.outputText).toHaveLength(60000);
  model.parameterReference = publishedParameterReferenceFixture();
  expect(
    parse(model).documentation?.examples.find((entry) => entry.key.startsWith('showcase-'))
      ?.outputText,
  ).toHaveLength(60000);
});
