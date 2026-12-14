import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  getInterfaceLanguages,
  getInterfaceMessages,
  getInterfacePublication,
} from '../../i18n/server';
import { readPublishedTestMessages } from '../../i18n/testing/published-messages';
import { getPublishedBlogCatalog } from '../../modules/blog/server';
import { createBlogCatalog, createBlogSummary } from '../../modules/blog/testing';
import { getPublishedHome } from '../../modules/home/server';
import { publishedHomeFixture } from '../../modules/home/testing';
import { getPublishedModelIndex } from '../../modules/models/server';
import { getPublishedSite } from '../../modules/site/server';
import { publishedSiteFixture } from '../../modules/site/testing';
import { GET } from '../llms-full.txt/route';

vi.mock('../../i18n/server', () => ({
  getInterfaceLanguages: vi.fn(),
  getInterfaceMessages: vi.fn(),
  getInterfacePublication: vi.fn(),
}));
vi.mock('../../modules/site/server', async (original) => ({
  ...(await original<object>()),
  getPublishedSite: vi.fn(),
}));
vi.mock('../../modules/models/server', () => ({ getPublishedModelIndex: vi.fn() }));
vi.mock('../../modules/home/server', () => ({ getPublishedHome: vi.fn() }));
vi.mock('../../modules/blog/server', async (original) => ({
  ...(await original<object>()),
  getPublishedBlogCatalog: vi.fn(),
}));

beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  vi.mocked(getInterfacePublication).mockResolvedValue({
    locale: 'en',
    revision: 'a'.repeat(64),
    initialized: true,
    languages: { defaultLocale: 'en', locales: [] },
    messages: readPublishedTestMessages('en'),
    site: null,
    legalLinks: [
      { slug: 'terms', title: 'Terms of Service', locale: 'en', canonicalPath: '/en/legal/terms' },
    ],
    navigationMenus: { 'site-header': null },
  });
  vi.mocked(getInterfaceLanguages).mockResolvedValue({ defaultLocale: 'en', locales: [] });
  vi.mocked(getInterfaceMessages).mockResolvedValue(readPublishedTestMessages('en'));
  vi.mocked(getPublishedSite).mockResolvedValue(publishedSiteFixture());
  vi.mocked(getPublishedHome).mockResolvedValue({
    home: publishedHomeFixture(),
    modelTotal: 8,
    providers: [],
    cards: [],
  });
  vi.mocked(getPublishedBlogCatalog).mockResolvedValue(
    createBlogCatalog([createBlogSummary(1, { title: 'Routing Architecture' })]),
  );
  vi.mocked(getPublishedModelIndex).mockResolvedValue({
    status: 'available',
    models: [
      {
        id: '00000000-0000-4000-8000-000000000001',
        slug: 'published-model',
        name: 'Published model',
        modelId: 'provider/model',
        summary: 'Published model description',
        category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
        modelKind: 'text' as const,
      },
    ],
  });
});

afterEach(() => vi.unstubAllEnvs());

test('llms-full publishes brand metadata, quickstart steps, models with modelId, FAQ, blog posts, and legal links', async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('stale-while-revalidate');
  const body = await response.text();
  expect(body).toContain('https://oneaster.test/models/published-model');
  expect(body).toContain('(`provider/model`)');
  expect(body).toContain('Routing Architecture');
  expect(body).toContain('https://oneaster.test/legal/terms');
  expect(body).toContain('https://oneaster.test/llms.txt');
});

test('llms-full returns 503 with no-store when model index is unavailable', async () => {
  vi.mocked(getPublishedModelIndex).mockResolvedValue({ status: 'unavailable', models: [] });
  const response = await GET();
  expect(response.status).toBe(503);
  expect(response.headers.get('cache-control')).toBe('no-store');
});
