import { beforeEach, expect, test, vi } from 'vitest';
import type * as ModelsServer from '../../../../modules/models/server';
import { readPublishedModelsQuery } from '../../../../modules/models/server';
import ModelsPage from '../models/page';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';

const upstream = vi.hoisted(() => ({ list: vi.fn() }));

vi.mock('../../../../modules/models/server', async (original) => ({
  ...(await original<typeof ModelsServer>()),
  getPublishedModels: upstream.list,
  getPublicCatalogModelPricing: () => Promise.resolve({ status: 'available', models: [] }),
  readCatalogPreviews: () => Promise.resolve({}),
}));
vi.mock('../published-pages', () => ({ readPublicLocale: () => Promise.resolve('en') }));
vi.mock('../../../../i18n/server', () => ({
  getPageInterface: (locale: string) => Promise.resolve({ locale }),
  getInterfaceLanguages: () => Promise.resolve({ defaultLocale: 'en', locales: [] }),
  getInterfacePublication: () => Promise.resolve({ site: null }),
  getInterfaceMessages: () => Promise.resolve(readPublishedTestMessages('en')),
}));
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error('NEXT_NOT_FOUND');
  },
}));

beforeEach(() => upstream.list.mockReset().mockResolvedValue({ docs: [], facets: null }));

test.each(['', '   '])(
  'a native blank homepage search %j reaches the selected catalog instead of a 404',
  async (search) => {
    await ModelsPage({
      searchParams: Promise.resolve({ search, category: 'image', availableOnly: 'true' }),
    });
    expect(upstream.list).toHaveBeenCalledWith(
      'en',
      { category: 'image', page: 1, limit: 100 },
      { categoryFacetScope: 'without-category' },
    );
  },
);

test('native homepage search words retain the existing trim and availableOnly filters', async () => {
  await ModelsPage({
    searchParams: Promise.resolve({
      search: '  Image task  ',
      category: 'image',
      availableOnly: 'true',
    }),
  });
  expect(upstream.list).toHaveBeenCalledWith(
    'en',
    { search: 'Image task', category: 'image', page: 1, limit: 100 },
    { categoryFacetScope: 'without-category' },
  );
});

test('duplicate blank search values remain rejected by the catalog page', async () => {
  await expect(ModelsPage({ searchParams: Promise.resolve({ search: ['', ''] }) })).rejects.toThrow(
    'NEXT_NOT_FOUND',
  );
  expect(upstream.list).not.toHaveBeenCalled();
});

test.each(['', '   '])(
  'the HTTP query parser still rejects an explicit blank search %j',
  (search) => {
    expect(() => readPublishedModelsQuery({ search })).toThrow();
  },
);
