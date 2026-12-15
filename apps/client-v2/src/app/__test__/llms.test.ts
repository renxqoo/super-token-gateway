import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  getInterfaceLanguages,
  getInterfaceMessages,
  getInterfacePublication,
} from '../../i18n/server';
import { readPublishedTestMessages } from '../../i18n/testing/published-messages';
import { getPublishedSite } from '../../modules/site/server';
import { getPublishedModelIndex } from '../../modules/models/server';
import { publishedSiteFixture } from '../../modules/site/testing';
import { GET } from '../llms.txt/route';
import { serializeLlms } from '../llms.txt/serialize-llms';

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

beforeEach(() => {
  vi.stubEnv('ONEASTER_SITE_ORIGIN', 'https://oneaster.test');
  vi.mocked(getInterfacePublication).mockResolvedValue({
    locale: 'en',
    revision: 'a'.repeat(64),
    initialized: true,
    languages: { defaultLocale: 'en', locales: [] },
    messages: readPublishedTestMessages('en'),
    site: null,
    legalLinks: [],
    navigationMenus: { 'site-header': null },
  });
  vi.mocked(getInterfaceLanguages).mockResolvedValue({ defaultLocale: 'en', locales: [] });
  vi.mocked(getInterfaceMessages).mockResolvedValue(readPublishedTestMessages('en'));
  vi.mocked(getPublishedSite).mockResolvedValue(publishedSiteFixture());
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

test('llms generates model links and external documentation without a CMS documentation dependency', async () => {
  const response = await GET();
  expect(response.status).toBe(200);
  expect(response.headers.get('cache-control')).toContain('stale-while-revalidate');
  const body = await response.text();
  expect(body).toContain('https://docs.oneaster.ai/en');
  expect(body).toContain('https://docs.oneaster.ai/llms.txt');
  expect(body).toContain('https://oneaster.test/llms-full.txt');
  expect(body).toContain('https://oneaster.test/models/published-model');
  expect(body).toContain('(`provider/model`)');
  expect(body).not.toContain('https://oneaster.test/docs');
  expect(getPublishedModelIndex).toHaveBeenCalledWith('en');
});

test('an unavailable model index cannot publish an incomplete successful llms response', async () => {
  vi.mocked(getPublishedModelIndex).mockResolvedValue({ status: 'unavailable', models: [] });
  expect((await GET()).status).toBe(503);
});

test('an unpublished site cannot publish an llms response', async () => {
  vi.mocked(getPublishedSite).mockResolvedValue(null);
  expect((await GET()).status).toBe(503);
});

test.each(['/models/hidden-model', '/models/hidden-model?ref=nav', '/en/models/hidden-model'])(
  'a curated menu cannot reintroduce a detail path excluded from the model index or omit published models (%s)',
  (path) => {
    const body = serializeLlms({
      site: publishedSiteFixture(),
      locale: 'en',
      origin: 'https://oneaster.test',
      messages: readPublishedTestMessages('en'),
      models: [
        {
          id: 'model-id',
          slug: 'visible-model',
          modelId: 'visible',
          name: 'Visible model',
          summary: 'Published',
          category: { key: 'text', name: 'text', id: '00000000-0000-4000-8000-000000000517' },
          modelKind: 'text' as const,
        },
      ],
      navigationMenu: {
        id: 'site-header',
        key: 'site-header',
        versionId: '1',
        updatedAt: '2026-12-01T00:00:00Z',
        items: [
          {
            id: 'hidden',
            target: '_self',
            link: { kind: 'internal', path, label: 'Hidden model' },
          },
          {
            id: 'visible',
            target: '_self',
            link: { kind: 'internal', path: '/models/visible-model#overview', label: 'Overview' },
          },
        ],
      },
    });
    expect(body).not.toContain('hidden-model');
    expect(body).toContain('https://oneaster.test/models/visible-model#overview');
  },
);
