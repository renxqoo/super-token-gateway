import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';
import { isValidElement, type ReactNode } from 'react';
import { renderToReadableStream } from 'react-dom/server';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError } from '../../../../lib/content/server';
import { publishedHomeFixture } from '../../../../modules/home/testing';
import { publishedModelViewFixture } from '../../../../modules/models/testing';
import { TestLocaleProvider } from '../../../../i18n/testing/locale-provider';
import type * as HomeServer from '../../../../modules/home/server';
import type * as Navigation from '../../../../lib/navigation';
import type * as SiteServer from '../../../../modules/site/server';
import Homepage, { generateMetadata as homeMetadata } from '../page';
import { RouteMessages } from '../../../../i18n/server';

const content = vi.hoisted(() => ({
  home: vi.fn(),

  quotes: vi.fn(),
  models: vi.fn(),
  pricing: vi.fn(),
  catalogue: vi.fn(),
  site: vi.fn(),
  languages: vi.fn(),
  messages: vi.fn(),
  locale: 'en',
  redirect: vi.fn(),
}));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  redirect: content.redirect,
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock('next/root-params', () => ({ locale: () => Promise.resolve(content.locale) }));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('../../../../i18n/server', () => ({
  getPageInterface: (locale: string) => Promise.resolve({ locale }),
  RouteMessages: ({ children }: { children: ReactNode }) => children,
  getLanguagePublication: content.languages,
  getInterfaceLanguages: content.languages,
  getInterfaceMessages: content.messages,
}));
vi.mock('../../../../modules/models/server', () => ({
  getPublicModelQuotes: content.quotes,
  getPublishedModels: content.models,
  getPublicModelPricing: content.pricing,
  getPublicPricingCatalog: content.catalogue,
  getPublishedModel: () => Promise.resolve(null),
}));
vi.mock('../../../../modules/home/server', async (original) => ({
  ...(await original<typeof HomeServer>()),
  getPublishedHome: content.home,
}));
vi.mock('../../../../modules/site/server', async (original) => ({
  ...(await original<typeof SiteServer>()),
  getPublishedSite: content.site,
}));

const stamp = '2026-10-23T00:00:00.000Z';
function home() {
  return {
    ...publishedHomeFixture(),
    locale: 'en',
    seo: {
      title: 'Published home',
      description: 'Public content description',
      canonicalPath: '/en',
      allowIndex: true,
    },
    contentUpdatedAt: stamp,
    translations: [
      { locale: 'en', canonicalPath: '/en', allowIndex: true, contentUpdatedAt: stamp },
      { locale: 'zh', canonicalPath: '/zh', allowIndex: false, contentUpdatedAt: stamp },
      { locale: 'fr', canonicalPath: '/fr', allowIndex: true, contentUpdatedAt: stamp },
    ],
  };
}

function props(value: unknown) {
  if (!isValidElement<Record<string, unknown>>(value)) throw new Error('Expected rendered element');
  if (value.type === RouteMessages) return props(value.props.children);
  return value.props;
}
beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  content.locale = 'en';
  content.redirect.mockReset().mockImplementation(() => {
    throw new Error('NEXT_REDIRECT');
  });
  content.catalogue.mockReset().mockResolvedValue({ status: 'available', models: [] });
  content.models.mockReset().mockResolvedValue({ docs: [] });
  content.pricing.mockReset().mockResolvedValue({ status: 'available', models: [] });
  content.messages.mockReset().mockResolvedValue(readPublishedTestMessages('en'));
  content.home
    .mockReset()
    .mockResolvedValue({ home: home(), modelTotal: 8, providers: [], cards: [] });

  content.quotes.mockReset().mockResolvedValue({ status: 'available', quotes: [] });

  content.site
    .mockReset()
    .mockResolvedValue({ brand: { name: 'OneAster' }, footer: { socialLinks: [] } });
  content.languages.mockReset().mockResolvedValue({
    locales: [
      { code: 'en', htmlLang: 'en' },
      { code: 'zh', htmlLang: 'zh' },
    ],
  });
});
test('homepage consume published Site/Home using the explicit UI contract', async () => {
  const page = await Homepage();
  expect(props(page).home).toEqual(home());
  expect(content.quotes).not.toHaveBeenCalled();
  expect(content.home).toHaveBeenCalledWith('en');
  const metadata = await homeMetadata();
  expect(metadata.title).toEqual({ absolute: 'Published home' });
  expect(metadata.alternates).toEqual({
    canonical: 'https://oneaster.test/',
    languages: { en: 'https://oneaster.test/', 'x-default': 'https://oneaster.test/' },
  });
  expect(metadata.robots).toEqual({
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  });
});

test('homepage renders published CMS news articles when available', async () => {
  const title = 'Published blog article';
  const selected = home();
  selected.news.articles = [
    {
      id: 'article-1',
      versionId: 'version',
      updatedAt: stamp,
      readingTimeMinutes: 3,
      slug: 'published-article',
      title,
      summary: 'A published summary',
      tags: [],
      cover: null,
      publishedAt: stamp,
    },
  ];
  content.home.mockResolvedValue({ home: selected, modelTotal: 0, providers: [], cards: [] });
  const stream = await renderToReadableStream(
    <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
  );
  await stream.allReady;
  const doc = new DOMParser().parseFromString(await new Response(stream).text(), 'text/html');
  expect(doc.querySelector('#blog')).toHaveTextContent(title);
  expect(doc.querySelector('#blog a[href="/blog/published-article"]')).not.toBeNull();
  expect(doc.querySelector('#blog a[href="/blog"]')).toBeNull();
});

test('metadata and hero are composed from the same published homepage', async () => {
  const metadata = await homeMetadata();
  expect(metadata.robots).toEqual({
    index: true,
    follow: true,
    googleBot: {
      index: true,
      follow: true,
      'max-image-preview': 'large',
      'max-snippet': -1,
      'max-video-preview': -1,
    },
  });

  const stream = await renderToReadableStream(
    <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
  );
  await stream.allReady;
  const rendered = new DOMParser().parseFromString(await new Response(stream).text(), 'text/html');
  const hero = rendered.querySelector('section[aria-labelledby="home-title"]');
  expect(hero?.querySelector('h1')).toHaveTextContent(home().hero.title);
  expect(hero).toHaveTextContent(home().hero.description);
});

test('unpublished home has no model recommendations or local body copy', async () => {
  const model = publishedModelViewFixture();
  content.home.mockResolvedValue({
    home: null,
    modelTotal: 8,
    providers: [],
    cards: [{ ...model, name: 'Independent CMS model' }],
  });
  const stream = await renderToReadableStream(
    <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
  );
  await stream.allReady;
  const html = await new Response(stream).text();
  const renderedDocument = new DOMParser().parseFromString(html, 'text/html');
  expect(renderedDocument.querySelectorAll('main')).toHaveLength(1);
  expect(renderedDocument.querySelector('main')).toHaveAttribute('id', 'main');
  expect(renderedDocument.querySelectorAll('h1')).toHaveLength(1);
  expect(html).not.toContain('Independent CMS model');
  expect(content.pricing).not.toHaveBeenCalled();
  expect(html).not.toContain(home().hero.description);
  expect(html).not.toContain(home().faq.items[0].question);
  expect((await homeMetadata()).robots).toEqual({ index: false, follow: false });
});

test('a homepage body outage keeps a clear error without substituting an unselected featured model', async () => {
  content.home.mockRejectedValue(new ContentReadError('unavailable'));
  content.models.mockResolvedValue({
    docs: [
      {
        ...publishedModelViewFixture(),
        name: 'Available CMS embedding',
        category: {
          key: 'embedding',
          name: 'embedding',
          id: '00000000-0000-4000-8000-000000000517',
        },
        modelKind: 'embedding' as const,
      },
    ],
  });
  const stream = await renderToReadableStream(
    <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
  );
  await stream.allReady;
  const html = await new Response(stream).text();
  const renderedDocument = new DOMParser().parseFromString(html, 'text/html');
  expect(renderedDocument.querySelectorAll('main')).toHaveLength(1);
  expect(renderedDocument.querySelector('main')).toHaveTextContent('Unable to load this content');
  expect(renderedDocument.querySelector('main')).not.toHaveTextContent('Available CMS embedding');
  expect(renderedDocument.querySelector('main')).not.toHaveTextContent(
    'There is no published content',
  );
  expect(html).not.toContain(home().hero.description);
  expect((await homeMetadata()).robots).toEqual({ index: false, follow: false });
});

function delay<T>(value: T, milliseconds: number) {
  return new Promise<T>((resolve) => {
    setTimeout(() => resolve(value), milliseconds);
  });
}

test('slow discovery does not delay the guide or expose an API panel without published examples', async () => {
  vi.useFakeTimers();
  content.models.mockImplementation(() => delay({ docs: [], totalDocs: 342 }, 2000));
  let complete = false;
  let rendered: Promise<string> | undefined;
  try {
    const stream = await renderToReadableStream(
      <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
    );
    rendered = new Response(stream).text();
    const completion = stream.allReady.then(() => {
      complete = true;
      return null;
    });
    await vi.advanceTimersByTimeAsync(2100);
    expect(complete).toBe(true);
    await completion;
    const renderedDocument = new DOMParser().parseFromString(await rendered, 'text/html');
    const guide = renderedDocument.querySelector('#api-example #console');
    expect(guide).toHaveTextContent('Create an API key');
    expect(guide?.querySelector('#workbench')).toBeNull();
    expect(renderedDocument.querySelector('#workbench')).toBeNull();
    const pricing = renderedDocument.querySelector('#pricing');
    expect(pricing?.querySelector('h2')).toHaveTextContent('Pricing and discounts');
    expect(pricing?.querySelector('a[href="/pricing"]')).toHaveTextContent('View pricing');
    expect(pricing?.querySelector('button, h3')).toBeNull();
  } finally {
    await vi.runAllTimersAsync();
    await rendered;
    vi.useRealTimers();
  }
});

test('slow featured model quotes do not block the published homepage shell', async () => {
  vi.useFakeTimers();
  const quotes = { status: 'available', quotes: [] };
  content.quotes.mockImplementation(() => delay(quotes, 200));
  let result: Record<string, unknown> | null = null;
  const rendering = Homepage().then((page) => {
    result = props(page);
    return page;
  });
  try {
    await vi.advanceTimersByTimeAsync(50);
    expect(result).toMatchObject({ home: home() });
    await vi.advanceTimersByTimeAsync(150);
    expect(content.quotes).not.toHaveBeenCalled();
  } finally {
    await vi.runAllTimersAsync();
    await rendering;
    vi.useRealTimers();
  }
});

test('a slow full pricing catalog does not delay the published homepage shell', async () => {
  vi.useFakeTimers();
  content.catalogue.mockImplementation(() => delay({ status: 'available', models: [] }, 200));
  let result: Record<string, unknown> | null = null;
  const rendering = Homepage().then((page) => {
    result = props(page);
    return page;
  });
  try {
    await vi.advanceTimersByTimeAsync(50);
    expect(result).toMatchObject({ home: home() });
    expect(content.catalogue).not.toHaveBeenCalled();
  } finally {
    await vi.runAllTimersAsync();
    await rendering;
    vi.useRealTimers();
  }
});

test.each(['rejected', 'unavailable', 'invalid-response', 'configuration'] as const)(
  'published page %s failures leave an empty content region and noindex metadata',
  async (reason) => {
    content.home.mockRejectedValue(new ContentReadError(reason));
    content.site.mockRejectedValue(new ContentReadError(reason));
    expect(props(await Homepage()).emptyVariant).toBe('unavailable');
    expect((await homeMetadata()).robots).toEqual({ index: false, follow: false });
  },
);
test('homepage content can explicitly disable indexing', async () => {
  const value = home();
  value.seo.allowIndex = false;
  content.home.mockResolvedValue({ home: value, modelTotal: 8, providers: [], cards: [] });
  expect((await homeMetadata()).robots).toEqual({ index: false, follow: true });
});
test('a foreign homepage canonical cannot manufacture a hreflang target', async () => {
  const value = home();
  value.translations[0].canonicalPath = '/en/models/unrelated';
  content.home.mockResolvedValue({ home: value, modelTotal: 8, providers: [], cards: [] });
  await expect(homeMetadata()).rejects.toMatchObject({ reason: 'invalid-response' });
});

afterEach(() => vi.unstubAllEnvs());

test('homepage keeps published content and defers model pricing behind its catalog boundary', async () => {
  const page = await Homepage();
  expect(props(page).home).toEqual(home());
  expect(content.pricing).not.toHaveBeenCalled();
  expect(content.catalogue).not.toHaveBeenCalled();
  expect(props(props(page).children).fallback).toBeDefined();
  expect(props(props(page).api).fallback).toBeDefined();
});

test('payment order return takes precedence over the legacy full-pricing shortcut', async () => {
  const id = '00000000-0000-4000-8000-000000000001';
  await expect(
    Homepage({ searchParams: Promise.resolve({ order_id: id, pricing: 'full' }) }),
  ).rejects.toThrow('NEXT_REDIRECT');
  expect(content.redirect).toHaveBeenCalledWith({
    locale: 'en',
    href: `/console/recharges/${id}?returned=1`,
  });
  expect(content.home).not.toHaveBeenCalled();
});

test('the old full-pricing shortcut redirects to the complete localized pricing page', async () => {
  content.locale = 'zh';
  await expect(
    Homepage({ searchParams: Promise.resolve({ pricing: 'full', order_id: 'invalid' }) }),
  ).rejects.toThrow('NEXT_REDIRECT');
  expect(content.redirect).toHaveBeenCalledWith({
    locale: 'zh',
    href: '/pricing?pricing=full#model-rates',
  });
  expect(content.home).not.toHaveBeenCalled();
});

test('published section order and visibility control both the homepage and its guide links', async () => {
  const value = home();
  value.benefits.sortOrder = 1;
  value.unifiedApi.sortOrder = 2;
  value.walkthrough.hidden = true;
  value.faq.hidden = true;
  value.apiExamples.hidden = true;
  content.home.mockResolvedValue({ home: value, modelTotal: 0, providers: [], cards: [] });
  const stream = await renderToReadableStream(
    <TestLocaleProvider>{await Homepage()}</TestLocaleProvider>,
  );
  await stream.allReady;
  const doc = new DOMParser().parseFromString(await new Response(stream).text(), 'text/html');
  expect(
    [...doc.querySelectorAll('h2:not(.sr-only)')].slice(0, 2).map((item) => item.textContent),
  ).toEqual([value.benefits.title, value.unifiedApi.title]);
  expect(doc.querySelector('#console,#faq,#workbench,a[href="#workbench"]')).toBeNull();
});
