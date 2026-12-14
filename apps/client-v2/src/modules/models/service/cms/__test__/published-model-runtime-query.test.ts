import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ContentReadError, readPublicEnvelope } from '../../../../../lib/content/server';
import { publishedEnvelopeFixture, publishedPageFixture } from '../../../testing/published-model';
import { getPublishedModels } from '../read-published-models.server';
import {
  normalizePublishedModelsQuery,
  readPublishedModelsQuery,
} from '../published-model-query.server';
vi.mock('../../../../../lib/content/server', async (original) => ({
  ...(await original<object>()),
  readPublicEnvelope: vi.fn(),
}));
beforeEach(() => {
  vi.mocked(readPublicEnvelope).mockReset();
});
afterEach(() => vi.unstubAllEnvs());
const id = (number: number) => `00000000-0000-4000-8000-${String(number).padStart(12, '0')}`;

test('UUID saved filters preserve 100 identities without numeric or legacy ID aliases', async () => {
  const ids = Array.from({ length: 100 }, (_, index) => id(index + 1));
  const query = readPublishedModelsQuery({
    ids: ids.join(','),

    availableOnly: 'true',
    page: '2',
    limit: '10',
  });
  expect(query).toEqual({ ids, availableOnly: true, page: 2, limit: 10 });
  expect(normalizePublishedModelsQuery({ ids: [id(1), id(1), id(2)] }).values.ids).toBe(
    `${ids[0]},${ids[1]}`,
  );
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publishedEnvelopeFixture(publishedPageFixture([], { page: 2, limit: 10 })),
  );
  await getPublishedModels('en', query);
  expect(readPublicEnvelope).toHaveBeenCalledWith(
    '/v1/public/models',
    {
      locale: 'en',
      ids: ids.join(','),

      page: 2,
      pageSize: 10,
    },
    undefined,
  );
});

test.each([
  { ids: '' },
  { ids: '1,2' },
  { ids: '../admin' },
  { ids: `${id(1)},` },
  { ids: Array.from({ length: 101 }, (_, index) => id(index + 1)).join(',') },
])('saved URL filters reject malformed or excessive UUIDs', (query) => {
  expect(() => readPublishedModelsQuery(query)).toThrow();
});

test.each([
  { ids: [] },
  { ids: [1] },
  { ids: ['bad'] },
  { page: NaN },
  { page: 0 },
  { limit: 101 },
  { sort: 'cost' },
  { featured: 'true' },
  { availableOnly: 1 },
  { search: ' ' },
  { search: 'x'.repeat(121) },
  { developer: '\nprivate' },
  { other: true },
])('internal callers cannot bypass the catalog query contract', (query) => {
  expect(() => Reflect.apply(normalizePublishedModelsQuery, null, [query])).toThrow(
    ContentReadError,
  );
});

test('facet labels and counts come from the same catalog representation', async () => {
  const page = publishedPageFixture([]);
  const facets = {
    categories: [{ value: 'text', label: 'Text', count: 2 }],
    developers: [{ value: id(201), label: 'Published developer', count: 2 }],
    tasks: [{ value: 'music-generation', label: 'music-generation', count: 1 }],
    inputs: [{ value: 'text', label: 'text', count: 2 }],
    outputs: [{ value: 'audio', label: 'audio', count: 1 }],
    capabilities: [{ value: 'prompt-caching', label: 'prompt-caching', count: 1 }],
  };
  vi.mocked(readPublicEnvelope).mockResolvedValue(publishedEnvelopeFixture({ ...page, facets }));
  const publication = await getPublishedModels('en');
  expect(publication.facets).toMatchObject({
    locale: 'en',
    developers: [{ value: id(201), label: 'Published developer', count: 2 }],
    tasks: [{ value: 'music-generation', count: 1 }],
    outputModalities: [{ value: 'audio', count: 1 }],
  });
  expect(readPublicEnvelope).toHaveBeenCalledTimes(1);
});

test('regression: category totals use supported CMS queries and preserve other filters', async () => {
  const { signal } = new AbortController();
  const page = publishedPageFixture([]);
  vi.mocked(readPublicEnvelope)
    .mockResolvedValueOnce(
      publishedEnvelopeFixture({
        ...page,
        facets: { ...page.facets, categories: [{ value: 'image', label: 'image', count: 2 }] },
      }),
    )
    .mockResolvedValueOnce(
      publishedEnvelopeFixture({
        ...page,
        facets: {
          ...page.facets,
          categories: [
            { value: 'image', label: 'image', count: 2 },
            { value: 'text', label: 'text', count: 3 },
          ],
          tasks: [{ value: 'chat', label: 'chat', count: 3 }],
        },
      }),
    );
  const result = await getPublishedModels(
    'en',
    { category: 'image', search: 'illustration', developer: id(201) },
    { categoryFacetScope: 'without-category', signal },
  );
  expect(readPublicEnvelope).toHaveBeenNthCalledWith(
    1,
    '/v1/public/models',
    {
      locale: 'en',
      category: 'image',
      q: 'illustration',
      developer: id(201),
      page: 1,
      pageSize: 20,
    },
    signal,
  );
  expect(readPublicEnvelope).toHaveBeenNthCalledWith(
    2,
    '/v1/public/models',
    {
      locale: 'en',
      q: 'illustration',
      developer: id(201),
      page: 1,
      pageSize: 1,
    },
    signal,
  );
  expect(result.facets.categories).toEqual([
    { value: 'image', label: 'image', count: 2 },
    { value: 'text', label: 'text', count: 3 },
  ]);
  expect(result.facets.tasks).toEqual([]);
  expect(result.totalDocs).toBe(0);
});

test('category scope does not repeat an already unfiltered CMS read', async () => {
  const { signal } = new AbortController();
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publishedEnvelopeFixture(publishedPageFixture([])),
  );
  await getPublishedModels('en', undefined, { categoryFacetScope: 'without-category', signal });
  expect(readPublicEnvelope).toHaveBeenCalledExactlyOnceWith(
    '/v1/public/models',
    { locale: 'en', page: 1, pageSize: 20 },
    signal,
  );
});

test('a failed category aggregate rejects the catalog instead of hiding unavailable categories', async () => {
  vi.mocked(readPublicEnvelope)
    .mockResolvedValueOnce(publishedEnvelopeFixture(publishedPageFixture([])))
    .mockRejectedValueOnce(new ContentReadError('unavailable'));
  await expect(
    getPublishedModels('en', { category: 'image' }, { categoryFacetScope: 'without-category' }),
  ).rejects.toMatchObject({ reason: 'unavailable' });
});

test.each(
  [
    [{ value: 'one', label: 'One', count: 0 }],
    [{ value: 'one', label: 'One', count: 1.5 }],
    [{ value: 'one', count: 1 }],
    [
      { value: 'one', label: 'One', count: 1 },
      { value: 'one', label: 'One', count: 2 },
    ],
  ].map((developers) => ({ developers })),
)('invalid facets fail without inventing providers', async ({ developers }) => {
  const page = publishedPageFixture([]);
  vi.mocked(readPublicEnvelope).mockResolvedValue(
    publishedEnvelopeFixture({ ...page, facets: { ...page.facets, developers } }),
  );
  await expect(getPublishedModels('en')).rejects.toMatchObject({ reason: 'invalid-response' });
});

test('an unavailable aggregate cannot leave fabricated facets beside an empty result', async () => {
  vi.mocked(readPublicEnvelope).mockRejectedValue(new ContentReadError('unavailable'));
  await expect(getPublishedModels('en')).rejects.toMatchObject({ reason: 'unavailable' });
});
