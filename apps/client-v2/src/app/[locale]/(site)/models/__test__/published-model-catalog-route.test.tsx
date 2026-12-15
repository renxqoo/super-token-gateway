import type * as Navigation from 'next/navigation';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import ModelsPage, { generateMetadata } from '../page';
import { privateAuthMetadata } from '../../../../_seo/public-page';
import { ContentReadError } from '../../../../../lib/content/server';
import type * as ModelModule from '../../../../../modules/models/server';
import { readPublishedTestMessages } from '../../../../../i18n/testing/published-messages';
import { publishedModelViewFixture } from '../../../../../modules/models/testing';
import { publishedSiteFixture } from '../../../../../modules/site/testing';
import { PublishedModelList } from '../../../../../modules/models/published/server';
const source = vi.hoisted(() => ({
  models: vi.fn(),
  messages: vi.fn(),
  pricing: vi.fn(),
  site: vi.fn(),
}));
vi.mock('next/navigation', async (original) => ({
  ...(await original<typeof Navigation>()),
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));
vi.mock('next/root-params', () => ({ locale: () => Promise.resolve('en') }));
vi.mock('../../../../../i18n/server', () => ({
  getPageInterface: (locale: string) => Promise.resolve({ locale }),
  getInterfaceLanguages: () =>
    Promise.resolve({
      locales: [
        { code: 'en', htmlLang: 'en' },
        { code: 'zh', htmlLang: 'zh' },
      ],
    }),
  getInterfaceMessages: source.messages,
}));
vi.mock('../../../../../modules/site/server', async (original) => ({
  ...(await original<object>()),
  getPublishedSite: source.site,
}));
vi.mock('../../../../../modules/models/server', async (original) => ({
  ...(await original<typeof ModelModule>()),
  getPublishedModels: source.models,
  getPublicCatalogModelPricing: source.pricing,
  readCatalogPreviews: () => Promise.resolve({}),
  getPublishedModelFacets: () =>
    Promise.resolve({
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
      locale: 'en',
    }),
  getPublicModelQuotes: () => Promise.resolve({ status: 'unavailable', reason: 'configuration' }),
}));
beforeEach(() => {
  const site = publishedSiteFixture();
  site.translations = [
    { locale: 'en', canonicalPath: '/en', allowIndex: true, contentUpdatedAt: null },
    { locale: 'zh', canonicalPath: '/zh', allowIndex: true, contentUpdatedAt: null },
  ];
  source.site.mockReset().mockResolvedValue(site);
  source.pricing.mockReset().mockResolvedValue({ status: 'available', models: [] });
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  source.models.mockReset().mockResolvedValue({
    docs: [],
    page: 1,
    limit: 20,
    totalDocs: 0,
    totalPages: 0,
    hasNextPage: false,
    hasPrevPage: false,
  });
  const messages = structuredClone(readPublishedTestMessages('en'));
  messages.catalog.title = 'Published model catalog';
  messages.home.featured.description = 'Published model collection';
  messages.auth.login.title = 'Published sign in';
  messages.auth.register.title = 'Published registration';
  source.messages.mockReset().mockResolvedValue(messages);
});
afterEach(() => vi.unstubAllEnvs());
test('catalog metadata uses the published UI text, enabled languages and one canonical URL', async () => {
  const metadata = await generateMetadata({ searchParams: Promise.resolve({}) });
  expect(metadata.title).toBe('Published model catalog');
  expect(metadata.description).toBe('Published model collection');
  expect(metadata.alternates).toEqual({
    canonical: 'https://oneaster.test/models',
    languages: {
      en: 'https://oneaster.test/models',
      zh: 'https://oneaster.test/zh/models',
      'x-default': 'https://oneaster.test/models',
    },
  });
  expect(metadata.robots).toMatchObject({ index: true, follow: true });
});
test('filtered catalogs remain usable but do not advertise query variants for indexing', async () => {
  const metadata = await generateMetadata({
    searchParams: Promise.resolve({ task: 'chat', sort: 'name' }),
  });
  expect(metadata.robots).toEqual({ index: false, follow: true });
  expect(metadata.alternates?.canonical).toBe('https://oneaster.test/models');
  const page = await ModelsPage({
    searchParams: Promise.resolve({ category: 'text', task: 'chat', sort: 'name' }),
  });
  expect(source.models).toHaveBeenCalledWith(
    'en',
    { category: 'text', sort: 'name', task: 'chat' },
    { categoryFacetScope: 'without-category' },
  );
  expect(page.props.publication.docs).toEqual([]);
});
test('missing content configuration keeps catalog controls without fabricating model data', async () => {
  source.models.mockRejectedValue(new ContentReadError('configuration'));
  expect((await ModelsPage({ searchParams: Promise.resolve({}) })).props.publication).toBeNull();
});
test('missing directory copy keeps the catalog and model data visible', async () => {
  const messages = structuredClone(readPublishedTestMessages('en'));
  Reflect.deleteProperty(messages.catalog, 'directory');
  source.messages.mockResolvedValue(messages);
  const page = await ModelsPage({ searchParams: Promise.resolve({}) });
  expect(page.type).toBe(PublishedModelList);
  expect(source.models).toHaveBeenCalledWith('en', {}, { categoryFacetScope: 'without-category' });
  const metadata = await generateMetadata({ searchParams: Promise.resolve({}) });
  expect(metadata.robots).toMatchObject({ index: true, follow: true });
});
test('missing metadata copy uses message keys and warns without blocking the catalog', async () => {
  source.messages.mockResolvedValue({});
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  try {
    const metadata = await generateMetadata({ searchParams: Promise.resolve({}) });
    expect(metadata.title).toBe('catalog.title');
    expect(metadata.description).toBe('home.featured.description');
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('catalog.title'));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('home.featured.description'));
    const page = await ModelsPage({ searchParams: Promise.resolve({}) });
    expect(page.type).toBe(PublishedModelList);
  } finally {
    warn.mockRestore();
  }
});
test('private authentication titles also use the published locale messages', async () => {
  expect(await privateAuthMetadata('login')).toEqual({ title: 'Published sign in' });
  expect(await privateAuthMetadata('register')).toEqual({ title: 'Published registration' });
});

test('B-CATALOG-INVALID-QUERY malformed filter URLs produce a 404 before any upstream content request', async () => {
  await expect(
    ModelsPage({ searchParams: Promise.resolve({ capability: 'constructor', sort: 'toString' }) }),
  ).rejects.toThrow('NEXT_NOT_FOUND');
  expect(source.models).not.toHaveBeenCalled();
});

test('a valid query rejected by the content service leaves the catalog data unavailable', async () => {
  source.models.mockRejectedValue(new ContentReadError('rejected'));
  expect(
    (await ModelsPage({ searchParams: Promise.resolve({ task: 'chat' }) })).props.publication,
  ).toBeNull();
});

test('regression: CMS message failures do not reject catalog or authentication metadata', async () => {
  source.messages.mockRejectedValue(new ContentReadError('unavailable'));
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  expect((await generateMetadata({ searchParams: Promise.resolve({}) })).title).toBe(
    'catalog.title',
  );
  expect(await privateAuthMetadata('login')).toEqual({ title: 'auth.login.title' });
  expect(await privateAuthMetadata('register')).toEqual({ title: 'auth.register.title' });
});

test('regression: unpublished trial access does not suppress a model public pricing lookup', async () => {
  const card = {
    ...publishedModelViewFixture(),
    modelId: 'core-without-trial',
    requestExamples: [],
  };
  source.models.mockResolvedValue({
    docs: [card],
    page: 1,
    limit: 20,
    totalDocs: 1,
    totalPages: 1,
    hasNextPage: false,
    hasPrevPage: false,
  });
  await ModelsPage({ searchParams: Promise.resolve({}) });
  expect(source.pricing).toHaveBeenCalledExactlyOnceWith([card.modelId], undefined, 'en');
});

test('SSR supplies the catalog read timestamp together with its first page and Core pricing', async () => {
  const before = Date.now();
  const page = await ModelsPage({ searchParams: Promise.resolve({}) });
  expect(page.props.dataUpdatedAt).toBeGreaterThanOrEqual(before);
  expect(page.props.dataUpdatedAt).toBeLessThanOrEqual(Date.now());
  expect(page.props.pricing).toEqual({ status: 'available', models: [] });
});
