import { showcaseExample } from '../../../showcase-contract';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  publishedMediaFixture,
  publishedModelFixture,
  publishedParameterReferenceFixture,
} from '../../../testing';
import { parsePublishedModel } from '../parse-published-model.server';
beforeEach(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://delivery.test'));
afterEach(() => vi.unstubAllEnvs());
function fixture() {
  return {
    ...publishedModelFixture(),
    logo: null as unknown,
    showcase: [] as unknown,
    parameterReference: publishedParameterReferenceFixture(),
    media: {} as Record<string, unknown>,
  };
}
function parse(value: unknown, preview = false) {
  const source = preview
    ? {
        ...Object(value),
        translations: [],
        seo: { ...Object(Reflect.get(Object(value), 'seo')), allowIndex: false },
      }
    : value;
  return parsePublishedModel(source, { locale: 'en', slug: 'demo-orion-text-v1', preview });
}
test('a bound parameter upload resolves through the validated delivery binding', () => {
  const model = fixture();
  const image = publishedMediaFixture();
  Object.assign(model.parameterReference.fields[0], {
    type: 'url',
    defaultValue: { collection: 'media', id: image.mediaDocumentId },
  });
  model.parameterReference.scenarios = [];
  Reflect.deleteProperty(model.parameterReference, 'defaultScenarioKey');
  model.media['parameterReference.fields.00000000-0000-4000-8000-000000000702.defaultValue'] =
    image;
  expect(parse(model).documentation?.playground.fields[0]?.defaultValue).toBe(
    `https://delivery.test${image.url}`,
  );
});
test('showcase media and posters resolve independent validated bindings without rewriting source links', () => {
  const model = fixture();
  const image = publishedMediaFixture();
  const poster = publishedMediaFixture('00000000-0000-4000-8000-000000000303');
  model.showcase = [
    {
      id: '00000000-0000-4000-8000-000000000701',
      key: 'image',
      title: 'Image',
      description: '',
      usage: 'preview',
      previewContext: { prompt: '', settings: {} },
      recipe: null,
      recipeHash: null,
      reuseNotice: null,
      mediaType: 'image',
      media: image.bindingId,
      poster: poster.bindingId,
      alt: 'Image',
      outputText: null,
      provenance: {
        kind: 'illustration',
        sourceLabel: 'Source',
        sourceUrl: 'https://source.test',
        createdAt: null,
      },
    },
  ];
  model.media = {
    'showcase.00000000-0000-4000-8000-000000000701.media': image,
    'showcase.00000000-0000-4000-8000-000000000701.poster': poster,
  };
  expect(showcaseExample(parse(model).showcase[0])).toMatchObject({
    mediaUrl: `https://delivery.test${image.url}`,
    posterUrl: `https://delivery.test${poster.url}`,
    provenance: { sourceUrl: 'https://source.test' },
  });
});
test('private media binding uses only the same-origin preview BFF', () => {
  const model = fixture();
  const image = publishedMediaFixture();
  image.url = `/v1/preview/media/${image.bindingId}`;
  model.logo = image;
  expect(parse(model, true).logo?.url).toBe(`/api/content-preview/media/${image.bindingId}`);
  expect(() => parse(model)).toThrow();
});
test('missing origin cannot leave validated media pointing at the frontend', () => {
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', '');
  const model = fixture();
  model.logo = publishedMediaFixture();
  expect(() => parse(model)).toThrow(expect.objectContaining({ reason: 'configuration' }));
});
test.each([
  { url: '//evil.test/media' },
  { bindingId: 12 },
  { digest: 'invalid' },
  { mimeType: 'image/svg+xml' },
])('invalid media metadata %j rejects the complete model', (change) => {
  const model = fixture();
  model.logo = { ...publishedMediaFixture(), ...change };
  expect(() => parse(model)).toThrow();
});
