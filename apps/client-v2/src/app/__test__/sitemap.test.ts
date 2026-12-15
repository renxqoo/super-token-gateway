import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readContentExport } from '../../lib/content/server';
import { readSitemap } from '../_seo/read-sitemap.server';
import { serializeSitemap } from '../_seo/serialize-sitemap';
import { GET } from '../sitemap.xml/route';
import { GET as getSection } from '../sitemap/[id]/route';
import robots from '../robots';
vi.mock('../../i18n/server', () => ({
  getLanguagePublication: () =>
    Promise.resolve({
      locales: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
        { code: 'cn', htmlLang: 'zh-CN' },
        { code: 'fr', htmlLang: 'fr' },
      ],
    }),
}));
vi.mock('next/server', () => ({ connection: () => Promise.resolve() }));
vi.mock('../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readContentExport: vi.fn(),
}));
const updatedAt = '2026-10-23T00:00:00.000Z';
const translation = { locale: 'en', canonicalPath: '/en/models/demo', updatedAt, allowIndex: true };
function item(changes: Record<string, unknown> = {}) {
  return {
    ...translation,
    kind: 'model',
    translations: [
      translation,
      { locale: 'zh', canonicalPath: '/zh/models/demo', updatedAt, allowIndex: true },
      { locale: 'fr', canonicalPath: '/fr/models/demo', updatedAt, allowIndex: false },
    ],
    ...changes,
  };
}
const origin = 'https://oneaster.test';
async function read() {
  return (await readSitemap(origin)).model;
}
function section(id: string) {
  return getSection(new Request(`${origin}/sitemap/${id}`), { params: Promise.resolve({ id }) });
}
function publication(canonicalPath: string, modified: string) {
  const entry = { locale: 'en', canonicalPath, updatedAt: modified, allowIndex: true };
  return { ...entry, translations: [entry] };
}
beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  vi.mocked(readContentExport).mockReset().mockResolvedValue([item()]);
});
afterEach(() => vi.unstubAllEnvs());
test('the index omits unverifiable change times when removing an older published URL', async () => {
  const published = [
    item(),
    publication('/en', '2026-10-25T00:00:00.000Z'),
    publication('/en/blog/launch', '2026-10-24T00:00:00.000Z'),
  ];
  vi.mocked(readContentExport).mockResolvedValue([
    ...published,
    publication('/en/blog/old', '2026-10-22T00:00:00.000Z'),
  ]);
  expect(await (await section('blog.xml')).text()).toContain(`<loc>${origin}/blog/old</loc>`);
  vi.mocked(readContentExport).mockResolvedValue(published);
  const index = await GET();
  const xml = await index.text();
  expect(index.headers.get('content-type')).toContain('application/xml');
  expect([...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([
    `${origin}/sitemap-pages.xml`,
    `${origin}/sitemap-model.xml`,
    `${origin}/sitemap-blog.xml`,
  ]);
  expect(xml).not.toContain('<lastmod>');
  const blog = await (await section('blog.xml')).text();
  expect(blog).not.toContain('/blog/old');
  expect(blog).toContain(`<loc>${origin}/blog/launch</loc><lastmod>2026-10-24T00:00:00.000Z`);
  expect(await (await section('pages.xml')).text()).not.toContain('/blog/launch');
});

test('a numeric sitemap rejects an entry returned in the wrong CMS bucket', async () => {
  const response = await section('0.xml');
  expect(response.status).toBe(503);
  expect(readContentExport).toHaveBeenCalledExactlyOnceWith('/v1/public/sitemap', { bucket: 0 });
});

test('numbered sitemap assigns CMS About and Models URLs to their independent buckets', async () => {
  vi.mocked(readContentExport).mockImplementation((_path, query) => {
    if (query.bucket === 2) return Promise.resolve([publication('/en/models', updatedAt)]);
    if (query.bucket === 15) return Promise.resolve([publication('/en/about', updatedAt)]);
    return Promise.resolve([]);
  });
  const models = await (await section('2.xml')).text();
  const about = await (await section('15.xml')).text();
  expect([...models.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([
    `${origin}/models`,
  ]);
  expect([...about.matchAll(/<loc>(.*?)<\/loc>/g)].map((match) => match[1])).toEqual([
    `${origin}/about`,
  ]);
});

test('an XML shard below 50,000 URLs cannot exceed 50 MiB after UTF-8 encoding and XML escaping', () => {
  const url = `${origin}/blog/${'é&amp;'.repeat(250)}`;
  const entries = Array.from({ length: 7000 }, (_, index) => ({
    url: `${url}-${index}`,
    alternates: {
      languages: { en: `${url}-${index}`, de: `${url}-de-${index}`, fr: `${url}-fr-${index}` },
    },
  }));
  expect(serializeSitemap(entries.slice(0, 10))).toContain('<urlset');
  expect(() => serializeSitemap(entries)).toThrow(ContentReadError);
});

test.each([
  [translation, { ...translation, canonicalPath: '/en/models/wrong' }],
  [translation, { ...translation, locale: 'zh', canonicalPath: '/zh/models/with?query' }],
])('conflicting localized canonicals make a known shard unavailable', async (translations) => {
  vi.mocked(readContentExport).mockResolvedValue([item({ translations })]);
  expect((await section('model.xml')).status).toBe(503);
});
test('a verified section publishes canonical self and indexed translations using the export timestamp', async () => {
  expect(await read()).toEqual([
    {
      url: 'https://oneaster.test/models/demo',
      lastModified: updatedAt,
      alternates: {
        languages: {
          en: 'https://oneaster.test/models/demo',
          zh: 'https://oneaster.test/zh/models/demo',
          'x-default': 'https://oneaster.test/models/demo',
        },
      },
    },
  ]);
  expect(readContentExport).toHaveBeenCalledExactlyOnceWith('/v1/public/sitemap', {});
});
test('cn translations never publish the route alias as a sitemap hreflang', async () => {
  vi.mocked(readContentExport).mockResolvedValue([
    item({
      translations: [
        translation,
        { ...translation, locale: 'cn', canonicalPath: '/cn/models/demo' },
      ],
    }),
  ]);
  const xml = serializeSitemap(await read());
  expect(xml).toContain('hreflang="zh-CN" href="https://oneaster.test/cn/models/demo"');
  expect(xml).not.toContain('hreflang="cn"');
});
test.each(['16.xml', '01.xml', 'model', 'unknown.xml'])(
  'unknown sitemap route %s returns 404 before transport',
  async (id) => {
    expect((await section(id)).status).toBe(404);
    expect(readContentExport).not.toHaveBeenCalled();
  },
);
test('an empty export advertises no sections', async () => {
  vi.mocked(readContentExport).mockResolvedValue([]);
  expect(await read()).toEqual([]);
  expect(await (await GET()).text()).not.toContain('<loc>');
});
test('legal sitemap paths use only published translations and the publication timestamp', async () => {
  vi.mocked(readContentExport).mockResolvedValue([publication('/en/legal/terms', updatedAt)]);
  const result = (await readSitemap(origin)).pages;
  expect(result).toEqual([
    {
      url: 'https://oneaster.test/legal/terms',
      lastModified: updatedAt,
      alternates: {
        languages: {
          en: 'https://oneaster.test/legal/terms',
          'x-default': 'https://oneaster.test/legal/terms',
        },
      },
    },
  ]);
  expect(serializeSitemap(result)).not.toContain('/zh/legal/terms');
});
test('duplicate canonical entries are rejected', async () => {
  vi.mocked(readContentExport).mockResolvedValue([item(), item()]);
  await expect(read()).rejects.toMatchObject({ reason: 'invalid-response' });
});

test('invalid data in a complete export fails the index instead of switching to buckets', async () => {
  vi.mocked(readContentExport).mockResolvedValue([item(), item()]);
  expect((await GET()).status).toBe(503);
  expect(readContentExport).toHaveBeenCalledExactlyOnceWith('/v1/public/sitemap', {});
});

test('a category above 50,000 URLs uses the bounded index even if the export completed', async () => {
  const models = Array.from({ length: 50_001 }, (_, i) =>
    publication(`/en/models/item-${i}`, updatedAt),
  );
  vi.mocked(readContentExport)
    .mockResolvedValueOnce(models)
    .mockResolvedValueOnce([publication('/en/models/probe-44', updatedAt)]);
  const index = await GET();
  expect(index.status).toBe(200);
  const xml = await index.text();
  expect(xml).toContain(`<loc>${origin}/sitemap-0.xml</loc>`);
  expect(xml).not.toContain('/sitemap-model.xml');
});
test.each([
  { translations: [] },
  { translations: [{ ...translation, allowIndex: false }] },
  { translations: [{ ...translation, updatedAt: '2026-10-24T00:00:00.000Z' }] },
  { translations: [{ ...translation, canonicalPath: '/zh/models/demo' }] },
  { updatedAt: 'invalid' },
  { canonicalPath: 'https://evil.test' },
  { locale: 'en_US' },
])('invalid canonical or translation data %j cannot create a sitemap entry', async (change) => {
  vi.mocked(readContentExport).mockResolvedValue([item(change)]);
  await expect(read()).rejects.toThrow();
});
test.each(['configuration', 'unavailable', 'invalid-response', 'rejected'] as const)(
  'an export %s failure does not become a partial sitemap or a new revision retry',
  async (reason) => {
    vi.mocked(readContentExport).mockRejectedValue(new ContentReadError(reason));
    await expect(read()).rejects.toMatchObject({ reason });
    expect(readContentExport).toHaveBeenCalledTimes(1);
  },
);
test('a deployment without public origin emits no URLs and does not request exports', async () => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', '');
  vi.stubEnv('ONEASTER_APP_ORIGIN', '');
  expect((await GET()).status).toBe(503);
  expect((await section('model.xml')).status).toBe(503);
  expect(readContentExport).not.toHaveBeenCalled();
});

test('sitemap XML escapes metadata and retains published language alternates', () => {
  const xml = serializeSitemap([
    {
      url: 'https://site.test/en/models/a?x=1&y=2',
      lastModified: new Date('2026-10-23T00:00:00.000Z'),
      alternates: { languages: { en: 'https://site.test/en/models/a?x=1&y=2' } },
    },
  ]);
  expect(xml).toContain('x=1&amp;y=2');
  expect(xml).toContain('<lastmod>2026-10-23T00:00:00.000Z</lastmod>');
  expect(xml).toContain('hreflang="en"');
  expect(xml).toContain('xmlns:xhtml=');
});

test.each(['https://oneaster.ai', 'https://oneaster.test'])(
  'robots blocks all crawling and omits the sitemap for %s',
  (siteOrigin) => {
    vi.stubEnv('ONEASTER_SITE_ORIGIN', siteOrigin);
    expect(robots()).toEqual({ rules: { userAgent: '*', disallow: '/' } });
  },
);
