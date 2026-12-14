import { showcaseExample } from '../../../showcase-contract';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { parsePublishedModel } from '../parse-published-model.server';
import { parseModelCard } from '../parse-model-card.server';
import {
  publishedModelFixture,
  publishedCardFixture,
  publishedMediaFixture,
} from '../../../testing/published-model';
beforeEach(() => vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'https://content.oneaster.test'));
afterEach(() => vi.unstubAllEnvs());

test('model and developer identities use their own revision-bound media', () => {
  const model = publishedModelFixture();
  const logo = publishedMediaFixture();
  const developerLogo = publishedMediaFixture('00000000-0000-4000-8000-000000000303');
  model.logo = logo;
  model.developer = {
    id: '00000000-0000-4000-8000-000000000201',
    title: 'Developer',
    website: null,
    logo: developerLogo,
  };
  const result = parsePublishedModel(model, { locale: 'en', slug: 'demo-orion-text-v1' });
  expect(result.logo?.url).toBe(
    'https://content.oneaster.test/v1/public/media/00000000-0000-4000-8000-000000000301',
  );
  expect(result.developerLogo?.url).toBe(
    'https://content.oneaster.test/v1/public/media/00000000-0000-4000-8000-000000000303',
  );
  model.developer = null;
  expect(parseModelCard(publishedCardFixture(model)).developerLogo).toBeNull();
});

test.each([
  { url: 'https://user:secret@cdn.example/image.png' },
  { url: 'ftp://cdn.example/image.png' },
  { url: '//cdn.example/image.png' },
  { url: 'javascript:alert(1)' },
  { url: 'https://cdn.example/image.png#fragment' },
  { url: '/api/content/assets/old.png' },
  { bindingId: 'bad' },
  { mediaDocumentId: 'bad' },
  { bytes: -1 },
  { digest: '' },
  { width: 0 },
  { height: 1.5 },
  { mimeType: 'text/html' },
  { alt: 1 },
])('untrusted media cannot bypass published binding validation', (change) => {
  const model = publishedModelFixture();
  model.logo = { ...publishedMediaFixture(), ...change };
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
});

test.each([
  'http://oss.oneaster.ai/objects/a?auth_key=opaque-signature',
  'https://cdn.one.test/objects/a?auth_key=opaque-signature',
  'https://media.two.test/assets/logo.png',
])('uses the CMS-provided CDN URL %s without a hardcoded media hostname', (url) => {
  const model = publishedModelFixture();
  model.logo = { ...publishedMediaFixture(), url, urlExpiresAt: '2026-11-04T00:00:00.000Z' };
  expect(parseModelCard(publishedCardFixture(model)).logo).toMatchObject({
    url,
    urlExpiresAt: '2026-11-04T00:00:00.000Z',
  });
});

test('rejects an invalid CDN URL expiry instead of silently accepting malformed metadata', () => {
  const model = publishedModelFixture();
  model.logo = {
    ...publishedMediaFixture(),
    url: 'https://cdn.test/logo.png',
    urlExpiresAt: 'invalid-time',
  };
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
});

test('preview bindings use only the same-origin media BFF', () => {
  const model = publishedModelFixture();
  const logo = publishedMediaFixture();
  logo.url = `/v1/preview/media/${logo.bindingId}`;
  model.logo = logo;
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
  expect(parseModelCard(publishedCardFixture(model), true).logo?.url).toBe(
    '/api/content-preview/media/00000000-0000-4000-8000-000000000301',
  );
});

test('configured loopback remains explicit, while a missing source cannot resolve media', () => {
  const model = publishedModelFixture();
  model.logo = publishedMediaFixture();
  vi.stubEnv('ONEASTER_CONTENT_ORIGIN', 'http://127.0.0.1:4193');
  expect(parseModelCard(publishedCardFixture(model)).logo?.url).toContain(
    'http://127.0.0.1:4193/v1/public/media/',
  );
  delete process.env.ONEASTER_CONTENT_ORIGIN;
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
});

test.each(['video', 'audio'] as const)(
  'native %s showcase bindings retain playable delivery URLs and provenance',
  (kind) => {
    const model = publishedModelFixture();
    const asset = {
      ...publishedMediaFixture(),
      mimeType: kind === 'video' ? 'video/mp4' : 'audio/mpeg',
      width: null,
      height: null,
    };
    model.media = { 'showcase.00000000-0000-4000-8000-000000000701.media': asset };
    model.showcase = [
      {
        id: '00000000-0000-4000-8000-000000000701',
        key: 'sample',
        title: 'Saved sample',
        description: '',
        usage: 'preview',
        previewContext: { prompt: '', settings: {} },
        recipe: null,
        recipeHash: null,
        reuseNotice: null,
        mediaType: kind,
        media: asset.bindingId,
        poster: null,
        alt: 'Saved sample',
        outputText: null,
        provenance: {
          kind: 'model-output',
          sourceLabel: 'Published capture',
          sourceUrl: 'https://evidence.example.test/capture',
          createdAt: '2026-10-23T00:00:00.000Z',
        },
      },
    ];
    expect(
      showcaseExample(
        parsePublishedModel(model, { locale: 'en', slug: 'demo-orion-text-v1' }).showcase[0],
      ),
    ).toMatchObject({
      mediaType: kind,
      mediaUrl: `https://content.oneaster.test${asset.url}`,
      provenance: {
        sourceUrl: 'https://evidence.example.test/capture',
        createdAt: '2026-10-23T00:00:00.000Z',
      },
    });
  },
);
test.each(['missing', 'wrong-type', 'text-media', 'wrong-poster', 'wrong-id'])(
  'showcase %s fails without substituting another asset',
  (failure) => {
    const model = publishedModelFixture();
    const image = publishedMediaFixture();
    const poster = {
      ...publishedMediaFixture('00000000-0000-4000-8000-000000000303'),
      mimeType: 'video/mp4',
    };
    const item = {
      id: '00000000-0000-4000-8000-000000000701',
      key: 'sample',
      title: 'Sample',
      description: '',
      usage: 'preview',
      previewContext: { prompt: '', settings: {} },
      recipe: null,
      recipeHash: null,
      reuseNotice: null,
      mediaType: 'image',
      media: image.bindingId as string | null,
      poster: null as string | null,
      alt: '',
      outputText: null,
      provenance: { kind: 'illustration', sourceLabel: 'Source', sourceUrl: null, createdAt: null },
    };
    model.media = {
      'showcase.00000000-0000-4000-8000-000000000701.media': image,
      'showcase.00000000-0000-4000-8000-000000000701.poster': poster,
    };
    if (failure === 'missing') item.media = null;
    if (failure === 'wrong-type') item.mediaType = 'audio';
    if (failure === 'text-media') item.mediaType = 'text';
    if (failure === 'wrong-poster') item.poster = poster.bindingId;
    if (failure === 'wrong-id') item.media = poster.bindingId;
    model.showcase = [item];
    expect(() =>
      parsePublishedModel(model, { locale: 'en', slug: 'demo-orion-text-v1' }),
    ).toThrow();
  },
);

test.each([undefined, 1, 'not-a-uuid'])(
  'an invalid native developer identity %j is rejected',
  (id) => {
    const model = publishedModelFixture();
    model.developer = { id, title: 'Developer', logo: null, website: null };
    expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
  },
);

test('catalog cards display the model cover independently from the SEO image', () => {
  const model = publishedModelFixture();
  const cover = { ...publishedMediaFixture(), width: 1280, height: 720, alt: 'Model cover' };
  model.cover = cover;
  model.seo = { image: null };
  expect(parseModelCard(publishedCardFixture(model)).cover).toMatchObject({
    url: 'https://content.oneaster.test/v1/public/media/00000000-0000-4000-8000-000000000301',
    width: 1280,
    height: 720,
    alt: 'Model cover',
  });
  model.cover = null;
  model.seo = { image: cover };
  expect(parseModelCard(publishedCardFixture(model)).cover).toBeNull();
});

test('preview cover URLs use the protected media proxy and unsupported protocols are rejected', () => {
  const model = publishedModelFixture();
  model.cover = {
    ...publishedMediaFixture(),
    url: '/v1/preview/media/00000000-0000-4000-8000-000000000301',
  };
  expect(parseModelCard(publishedCardFixture(model), true).cover?.url).toBe(
    '/api/content-preview/media/00000000-0000-4000-8000-000000000301',
  );
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
  model.cover = { ...publishedMediaFixture(), url: 'ftp://files.example/cover.png' };
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
  expect(() => parseModelCard(publishedCardFixture(model), true)).toThrow();
});

test('a video cannot be accepted as a card image cover', () => {
  const model = publishedModelFixture();
  model.cover = { ...publishedMediaFixture(), mimeType: 'video/mp4' };
  expect(() => parseModelCard(publishedCardFixture(model))).toThrow();
});

test('published business tags retain their editable identity and localized description', () => {
  const model = publishedModelFixture();
  model.tags = [
    {
      id: '00000000-0000-4000-8000-000000000501',
      key: 'coding',
      name: '代码开发',
      description: '用于代码任务',
    },
  ];
  expect(parseModelCard(publishedCardFixture(model)).tags).toEqual(model.tags);
});
