import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { parsePublishedModel } from '../parse-published-model.server';
import { showcasePublicationFixture } from '../../../testing';
import { isRecord } from '../../../../../lib/validation';
beforeEach(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://cms.example'));
afterEach(() => vi.unstubAllEnvs());

test.each(['imageGenerate', 'imageEdit', 'videoText', 'videoImage', 'preview'] as const)(
  'real CMS-published %s structures keep recipe identities, original inputs and output media separate',
  (kind) => {
    const { data } = showcasePublicationFixture(kind);
    const model = parsePublishedModel(data.model, { locale: 'en', slug: data.model.slug });
    const [item] = model.showcase;
    expect(item.id).toBe(data.model.showcase[0].id);
    expect(item.usage).toBe(kind === 'preview' ? 'preview' : 'remix');
    if (item.recipe) {
      expect(item.recipe.prompt).toBe(data.model.showcase[0].recipe?.prompt);
      for (const reference of item.recipe.references) {
        expect(item.assets[reference.media].mediaDocumentId).toBeTruthy();
        expect(item.assets[reference.media].digest).toMatch(/^[a-f0-9]{64}$/);
        expect(reference.media).not.toBe(item.media);
      }
    }
  },
);
function inputCase() {
  const source = showcasePublicationFixture('imageEdit').data.model;
  const reference = source.showcase[0].recipe?.references[0];
  if (!reference) throw new Error('Missing reference fixture');
  const path = `showcase.${source.showcase[0].id}.recipe.references.${reference.id}.media`;
  const media: Record<string, unknown> = source.media;
  if (!isRecord(media[path])) throw new Error('Missing media fixture');
  return { source, reference, path, media: media[path] };
}
test.each([
  { bytes: 0 },
  { bytes: 8 * 1024 * 1024 + 1 },
  { width: 8193 },
  { height: 8193 },
  { width: 8192, height: 8192 },
  { mimeType: 'image/gif' },
])('invalid original reference metadata %j cannot be decoded as an executable recipe', (change) => {
  const { source, media } = inputCase();
  Object.assign(media, change);
  expect(() => parsePublishedModel(source, { locale: 'en', slug: source.slug })).toThrow();
});
test('nullable dimensions are preserved for later image decoding and preview context null values are kept as read-only content', () => {
  const { source, media } = inputCase();
  Object.assign(media, { width: null, height: null });
  const [item] = parsePublishedModel(source, { locale: 'en', slug: source.slug }).showcase;
  expect(
    Object.values(item.assets).some((asset) => asset.width === null && asset.height === null),
  ).toBe(true);
  const preview = showcasePublicationFixture('preview').data.model;
  Object.assign(preview.showcase[0], {
    previewContext: { prompt: null, settings: null },
    provenance: {},
  });
  const [parsed] = parsePublishedModel(preview, { locale: 'en', slug: preview.slug }).showcase;
  expect(parsed.previewContext).toEqual({ prompt: null, settings: null });
  expect(parsed.provenance).toBeUndefined();
});
test('conflicting metadata for the same binding cannot be mixed across ordered reference rows', () => {
  const { source, reference, path, media } = inputCase();
  const nextId = '00000000-0000-4000-8000-000000000999';
  source.showcase[0].recipe?.references.push({ ...reference, id: nextId });
  Object.assign(source.media, {
    [path.replace(reference.id, nextId)]: { ...media, alt: 'Conflict' },
  });
  expect(() => parsePublishedModel(source, { locale: 'en', slug: source.slug })).toThrow();
});
test('duplicate artwork identities or legacy top-level executable fields are rejected instead of being dual-read', () => {
  const { source } = inputCase();
  source.showcase.push(source.showcase[0]);
  expect(() => parsePublishedModel(source, { locale: 'en', slug: source.slug })).toThrow();
  const clean = inputCase().source;
  Object.assign(clean.showcase[0], { prompt: 'Legacy', settings: {} });
  expect(() => parsePublishedModel(clean, { locale: 'en', slug: clean.slug })).toThrow();
});
