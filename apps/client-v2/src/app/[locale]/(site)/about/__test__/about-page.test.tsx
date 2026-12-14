import { renderToReadableStream } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../../../lib/content/server';
import { TestLocaleProvider } from '../../../../../i18n/testing/locale-provider';
import { publishedSiteFixture } from '../../../../../modules/site/testing';
import type * as ContentServer from '../../../../../lib/content/server';
import type * as Navigation from '../../../../../lib/navigation';
import type * as SiteServer from '../../../../../modules/site/server';
import AboutPage, { generateMetadata } from '../page';
import { testMessages } from '../../../../../i18n/testing/messages';

const upstream = vi.hoisted(() => ({
  locale: 'en',
  site: vi.fn(),
  content: vi.fn(),
  pageInterface: vi.fn(),
}));

vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<typeof ContentServer>()),
  readPublicEnvelope: upstream.content,
}));

vi.mock('../../published-pages', () => ({
  readPublicLocale: () => Promise.resolve(upstream.locale),
}));

vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

vi.mock('../../../../../i18n/server', () => ({
  getPageInterface: upstream.pageInterface,
}));

vi.mock('../../../../../modules/site/server', async (original) => ({
  ...(await original<typeof SiteServer>()),
  getPublishedSite: upstream.site,
}));

vi.mock('../../../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  useRouter: () => ({ refresh: vi.fn() }),
}));

async function renderAbout(locale = 'en') {
  upstream.locale = locale;
  const page = await AboutPage();
  const stream = await renderToReadableStream(
    <TestLocaleProvider initialLocale={locale}>{page}</TestLocaleProvider>,
  );
  await stream.allReady;
  return new DOMParser().parseFromString(await new Response(stream).text(), 'text/html');
}

beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  upstream.locale = 'en';
  upstream.content
    .mockReset()
    .mockImplementation((_path: string, { locale }: { locale: string }) =>
      Promise.resolve({ data: { about: publication(locale) } }),
    );
  upstream.site.mockReset().mockResolvedValue(publishedSiteFixture());
  upstream.pageInterface.mockReset().mockImplementation((locale: string) =>
    Promise.resolve({
      locale,
      messages: testMessages[locale],
      languages: {
        locales: [
          { code: 'en', htmlLang: 'en' },
          { code: 'zh', htmlLang: 'zh-CN' },
          { code: 'ar', htmlLang: 'ar' },
        ],
      },
    }),
  );
});

afterEach(() => {
  vi.unstubAllEnvs();
});

function publication(locale: string) {
  const zh = locale === 'zh';
  const updatedAt = '2026-12-01T00:00:00.000Z';
  const canonicalPath = `/${locale}/about`;
  return {
    id: '00000000-0000-4000-8000-000000000001',
    versionId: '00000000-0000-4000-8000-000000000002',
    updatedAt,
    publishedAt: updatedAt,
    data: {
      body: {
        version: 1,
        children: [
          {
            type: 'heading',
            level: 2,
            children: [{ type: 'text', text: zh ? '我们的团队' : 'Our team' }],
          },
          {
            type: 'paragraph',
            children: [
              { type: 'text', text: zh ? '连接创作者' : 'Serving creators', format: ['bold'] },
              {
                type: 'link',
                url: 'https://example.org/team',
                children: [{ type: 'text', text: 'More' }],
              },
            ],
          },
        ],
      },
    },
    media: {},
    relations: {},
    seo: {
      title: zh ? '关于我们' : 'Inside OneAster',
      description: zh ? '了解我们的产品' : 'Meet our team',
      allowIndex: true,
      canonicalPath,
      image: null,
    },
    translations: [{ locale, canonicalPath, allowIndex: true, updatedAt }],
  };
}

test('About uses its own published copy, search and social metadata, alternate links and AboutPage schema', async () => {
  const doc = await renderAbout();
  expect(upstream.content).toHaveBeenCalledWith('/v1/public/about', { locale: 'en' });
  const main = doc.querySelector('main#main');
  expect(main?.querySelector('h1')).toHaveTextContent('Inside OneAster');
  expect(main?.querySelector('article h2')).toHaveTextContent('Our team');
  expect(main?.querySelector('article strong')).toHaveTextContent('Serving creators');
  expect(main?.querySelector('article a')).toHaveAttribute('href', 'https://example.org/team');
  expect(main?.querySelector('a[href="/console/keys"]')).toHaveTextContent('Get an API key');
  expect(main?.querySelector('a[href="/models"]')).not.toBeNull();
  const schema: unknown = JSON.parse(
    doc.querySelector('script[type="application/ld+json"]')?.textContent ?? 'null',
  );
  expect(schema).toMatchObject({
    '@graph': [
      { '@type': 'AboutPage', name: 'Inside OneAster', description: 'Meet our team' },
      { '@type': 'Organization' },
      { '@type': 'BreadcrumbList' },
    ],
  });
  const meta = await generateMetadata();
  expect(meta).toMatchObject({
    title: { absolute: 'Inside OneAster' },
    description: 'Meet our team',
    robots: { index: true, follow: true },
    openGraph: { title: 'Inside OneAster', description: 'Meet our team' },
    alternates: { canonical: 'https://oneaster.test/about' },
  });
  expect(meta.alternates?.languages).not.toHaveProperty('zh-CN');
});

test('a localized SEO title appears only once above the article when it matches the About label', async () => {
  const published = publication('zh');
  published.seo.title = '关于 OneAster';
  upstream.content.mockResolvedValueOnce({ data: { about: published } });
  const header = (await renderAbout('zh')).querySelector('main header');
  expect(header?.querySelector('h1')).toHaveTextContent('关于 OneAster');
  expect(header?.textContent?.match(/关于 OneAster/gi)).toHaveLength(1);
});

test('Chinese publication replaces unrelated site copy and the fixed story', async () => {
  const main = (await renderAbout('zh')).querySelector('main');
  expect(main?.querySelector('h1')).toHaveTextContent('关于我们');
  expect(main?.querySelector('article h2')).toHaveTextContent('我们的团队');
  expect(main).toHaveTextContent('连接创作者');
  expect(main).not.toHaveTextContent('Serving creators');
  expect(await generateMetadata()).toMatchObject({
    description: '了解我们的产品',
    alternates: { canonical: 'https://oneaster.test/zh/about' },
  });
});

test('missing About is not found and malformed rich text cannot make a page indexable', async () => {
  upstream.content.mockResolvedValueOnce({ data: { about: null } });
  await expect(AboutPage()).rejects.toThrow('NEXT_NOT_FOUND');
  const bad = {
    ...publication('en'),
    data: { body: { version: 1, children: [{ type: 'unknown' }] } },
  };
  upstream.content.mockResolvedValue({ data: { about: bad } });
  expect((await renderAbout()).querySelector('main')).toHaveTextContent(
    'Unable to load this content',
  );
  expect(await generateMetadata()).toMatchObject({ robots: { index: false } });
});

test('site noindex takes precedence over the independent page', async () => {
  const site = publishedSiteFixture();
  upstream.site.mockResolvedValue({ ...site, seo: { ...site.seo, allowIndex: false } });
  expect(await generateMetadata()).toMatchObject({ robots: { index: false } });
  expect((await renderAbout()).querySelector('script[type="application/ld+json"]')).toBeNull();
});

test('unavailable CMS renders empty state with noindex metadata and not-found triggers Next notFound', async () => {
  upstream.site.mockRejectedValueOnce(new ContentReadError('unavailable'));
  const doc = await renderAbout('en');
  expect(doc.querySelector('main')).toHaveTextContent('Unable to load this content');

  upstream.site.mockRejectedValueOnce(new ContentReadError('unavailable'));
  expect(await generateMetadata()).toEqual({ robots: { index: false, follow: true } });

  upstream.site.mockRejectedValueOnce(new ContentReadError('not-found'));
  await expect(AboutPage()).rejects.toThrow('NEXT_NOT_FOUND');

  upstream.site.mockResolvedValueOnce(null);
  await expect(AboutPage()).rejects.toThrow('NEXT_NOT_FOUND');
});
