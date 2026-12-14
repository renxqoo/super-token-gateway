import { expect, test } from 'vitest';
import { parseModelPageContent } from '../parse-model-content';
import { modelPageFixture } from '../testing/model-page';
function parseAsset(mediaUrl: string) {
  const page = modelPageFixture();
  page.examples[0] = { ...page.examples[0], mediaType: 'image', mediaUrl };
  return parseModelPageContent(page);
}
const binding = '00000000-0000-4000-8000-000000000301';
test('parameter previews accept only exact public binding URLs or the private same-origin BFF', () => {
  for (const mediaUrl of [`/v1/public/media/${binding}`, `/api/content-preview/media/${binding}`])
    expect(parseAsset(mediaUrl).examples[0].mediaUrl).toBe(mediaUrl);
});
test.each([
  '../secret',
  'short',
  `${binding}?grant=private`,
  `${binding}/file.webp`,
  'folder/../secret',
  '%2e%2e',
  'UPPERCASE',
])('invalid binding path %s is rejected', (suffix) => {
  expect(() => parseAsset(`/v1/public/media/${suffix}`)).toThrow();
});
test.each([
  '/assets/model-pages/release.2/cover.avif',
  '/api/content/assets/short.webp',
  '/api/media/file/name.png',
  'javascript:alert(1)',
  '//evil.test/logo',
])('retired or executable asset URL %s is rejected', (value) => {
  expect(() => parseAsset(value)).toThrow();
});
test('SEO assets use the same bound public media path', () => {
  const page = modelPageFixture();
  page.seo.imageUrl = `/v1/public/media/${binding}`;
  expect(parseModelPageContent(page).seo.imageUrl).toBe(page.seo.imageUrl);
});
