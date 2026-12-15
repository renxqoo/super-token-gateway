import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getInterfaceLanguages, getInterfacePublication } from '../../../i18n/server';
import { getAnnouncements } from '../../../modules/announcements/server';
import { getPublishedBlogCatalog } from '../../../modules/blog/server';
import { createBlogCatalog } from '../../../modules/blog/testing';
import { getPublishedHome, readHomeApi, readHomeCatalog } from '../../../modules/home/server';
import { publishedHomeFixture } from '../../../modules/home/testing';
import {
  getModelFooterGroups,
  getPublicPricingCatalog,
  getPublishedModels,
} from '../../../modules/models/server';
import { publishedViewPageFixture } from '../../../modules/models/testing';
import type * as SiteServer from '../../../modules/site/server';
import { getPublishedSite } from '../../../modules/site/server';
import {
  schedulePublicCacheWarmup,
  shouldWarmupPublicCache,
  warmupPublicCache,
} from '../warmup-public-cache.server';

vi.mock('../../../i18n/server', () => ({
  getInterfaceLanguages: vi.fn(),
  getInterfacePublication: vi.fn(),
}));
vi.mock('../../../modules/announcements/server', () => ({ getAnnouncements: vi.fn() }));
vi.mock('../../../modules/blog/server', () => ({ getPublishedBlogCatalog: vi.fn() }));
vi.mock('../../../modules/home/server', () => ({
  getPublishedHome: vi.fn(),
  readHomeApi: vi.fn(),
  readHomeCatalog: vi.fn(),
}));
vi.mock('../../../modules/models/server', () => ({
  getModelFooterGroups: vi.fn(),
  getPublicPricingCatalog: vi.fn(),
  getPublishedModels: vi.fn(),
}));
vi.mock('../../../modules/site/server', async (importOriginal) => ({
  ...(await importOriginal<typeof SiteServer>()),
  getPublishedSite: vi.fn(),
}));

const home = publishedHomeFixture();

beforeEach(() => {
  vi.mocked(getInterfaceLanguages).mockResolvedValue({ defaultLocale: 'en', locales: [] });
  vi.mocked(getInterfacePublication).mockResolvedValue({
    locale: 'en',
    revision: 'a'.repeat(64),
    initialized: true,
    languages: { defaultLocale: 'en', locales: [] },
    messages: {},
    site: null,
    legalLinks: [],
    navigationMenus: { 'site-header': null },
  });
  vi.mocked(getPublishedSite).mockResolvedValue(null);
  vi.mocked(getPublishedHome).mockResolvedValue({
    home,
    modelTotal: 8,
    providers: [],
    cards: [],
  });
  vi.mocked(getModelFooterGroups).mockResolvedValue([]);
  vi.mocked(getPublishedModels).mockResolvedValue({
    ...publishedViewPageFixture([]),
    facets: {
      categories: [],
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
      locale: 'en',
    },
  });
  vi.mocked(getPublishedBlogCatalog).mockResolvedValue(createBlogCatalog([]));
  vi.mocked(getAnnouncements).mockResolvedValue({ announcements: [], nextChangeAt: null });
  vi.mocked(getPublicPricingCatalog).mockResolvedValue({ status: 'available', models: [] });
  vi.mocked(readHomeCatalog).mockResolvedValue({ state: 'empty', models: [] });
  vi.mocked(readHomeApi).mockResolvedValue({ examples: [] });
});

afterEach(() => vi.unstubAllEnvs());

test('startup warmup stays disabled under Vitest and build phases', () => {
  expect(shouldWarmupPublicCache()).toBe(false);
  expect(schedulePublicCacheWarmup()).toBe(false);
});

test('warmupPublicCache preloads default locale public endpoints and swallows upstream failures', async () => {
  await warmupPublicCache();
  expect(getInterfaceLanguages).toHaveBeenCalledOnce();
  expect(getPublishedHome).toHaveBeenCalledWith('en');
  expect(getModelFooterGroups).toHaveBeenCalledWith('en');
  expect(readHomeCatalog).toHaveBeenCalledWith('en', []);
  expect(readHomeApi).toHaveBeenCalledWith('en', home, []);

  vi.mocked(getInterfaceLanguages).mockRejectedValueOnce(new Error('offline'));
  await expect(warmupPublicCache()).resolves.toBeUndefined();
});
