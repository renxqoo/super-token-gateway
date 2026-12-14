import { modelPricingFixture } from '../../../../modules/models/testing/pricing';
import { beforeEach, expect, test, vi } from 'vitest';
import { GET } from '../route';
import {
  getPublishedModels,
  getPublicCatalogModelPricing,
} from '../../../../modules/models/server';
vi.mock('../../../../modules/models/server', async (original) => ({
  ...(await original<object>()),
  getPublishedModels: vi.fn(),
  getPublicCatalogModelPricing: vi.fn(),
  readCatalogPreviews: vi.fn().mockResolvedValue({}),
}));
beforeEach(() => {
  vi.mocked(getPublishedModels).mockReset();
  vi.mocked(getPublicCatalogModelPricing)
    .mockReset()
    .mockResolvedValue({ status: 'available', models: [] });
});

test('catalog BFF forwards validated filters and the abort signal without caching', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue({
    docs: [],
    page: 2,
    limit: 20,
    totalDocs: 0,
    totalPages: 0,
    hasPrevPage: true,
    hasNextPage: false,
    facets: {
      locale: 'zh',
      categories: [],
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
    },
  });
  const request = new Request(
    'https://oneaster.test/api/content-models?locale=zh&category=image&page=2',
  );
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(getPublishedModels).toHaveBeenCalledExactlyOnceWith(
    'zh',
    { category: 'image', page: 2 },
    { signal: request.signal },
  );
});

test.each([
  'locale=en&page=2&page=3',
  'category=image',
  'locale=../en',
  'locale=en&category=bad%20category',
  'locale=en&page=0',
  'locale=en&private=true',
  'locale=en&budget=unknown',
])('invalid catalog input is rejected before reaching CMS: %s', async (query) => {
  expect((await GET(new Request(`https://oneaster.test/api/content-models?${query}`))).status).toBe(
    400,
  );
  expect(getPublishedModels).not.toHaveBeenCalled();
});

test('CMS failure produces a retryable error instead of fake empty results', async () => {
  vi.mocked(getPublishedModels).mockRejectedValue(new Error('offline'));
  const response = await GET(
    new Request('https://oneaster.test/api/content-models?locale=en&page=2'),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ error: 'catalog_unavailable' });
});

test('regression: pagination queries Core prices independently of CMS trial access and preserves content on a pricing outage', async () => {
  const { parsePublishedModelCard: parseModelCard } =
    await import('../../../../modules/models/server');
  const { publishedCardFixture, publishedViewPageFixture } =
    await import('../../../../modules/models/testing');
  const model = parseModelCard(publishedCardFixture());
  const publication = publishedViewPageFixture([
    model,
    { ...model, id: 'other', modelId: 'unsupported' },
  ]);
  vi.mocked(getPublishedModels).mockResolvedValue(publication);
  const pricing = {
    status: 'available',
    unavailableModelIds: ['unsupported'],
    models: [
      modelPricingFixture({
        modelId: model.modelId,
        modelName: 'public/image',
        available: true,
        priceVersion: 2,
        rows: [
          {
            discounted: false,
            category: 'image' as const,
            discount: null,
            durationPrices: [],
            resolution: null,
            durations: [],
            generateAudio: null,
            code: 'image',
            unit: 'image',
            priceMicro: '8000',
          },
        ],
      }),
    ],
  } as const;
  vi.mocked(getPublicCatalogModelPricing)
    .mockResolvedValueOnce(pricing)
    .mockResolvedValueOnce({ status: 'unavailable' });
  const request = new Request('https://oneaster.test/api/content-models?locale=en');
  expect(await (await GET(request)).json()).toMatchObject({ docs: publication.docs, pricing });
  expect(getPublicCatalogModelPricing).toHaveBeenCalledWith(
    [model.modelId, 'unsupported'],
    request.signal,
    'en',
  );
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    docs: publication.docs,
    pricing: { status: 'unavailable' },
  });
});

test('price and callable filters include later CMS pages and paginate only eligible models', async () => {
  const { parsePublishedModelCard } = await import('../../../../modules/models/server');
  const { publishedCardFixture, publishedViewPageFixture } =
    await import('../../../../modules/models/testing');
  const model = parsePublishedModelCard(publishedCardFixture());
  const docs = Array.from({ length: 101 }, (_, index) => ({
    ...model,
    id: String(index),
    modelId: `model-${index}`,
  }));
  vi.mocked(getPublishedModels).mockImplementation((_, query) => {
    const page = query?.page ?? 1;
    return Promise.resolve({
      ...publishedViewPageFixture(docs.slice((page - 1) * 100, page * 100)),
      page,
      limit: 100,
      totalDocs: 101,
      totalPages: 2,
      hasNextPage: page === 1,
      hasPrevPage: page > 1,
    });
  });
  vi.mocked(getPublicCatalogModelPricing).mockImplementation((ids) =>
    Promise.resolve({
      status: 'available',
      models: ids.map((modelId) =>
        modelPricingFixture({
          modelId,
          modelName: modelId,
          trialKinds: ['text'],
          available: modelId !== 'model-1',
          rows: [
            {
              code: 'image',
              unit: 'image',
              priceMicro: modelId === 'model-100' || modelId === 'model-1' ? '999999' : '1000000',
            },
          ],
        }),
      ),
    }),
  );
  const response = await GET(
    new Request(
      'https://oneaster.test/api/content-models?locale=en&availableOnly=true&budget=under1',
    ),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({ totalDocs: 1, docs: [{ modelId: 'model-100' }] });
});

test('one missing upstream quote cannot hide confirmed prices in a budget band', async () => {
  const { parsePublishedModelCard } = await import('../../../../modules/models/server');
  const { publishedCardFixture, publishedViewPageFixture } =
    await import('../../../../modules/models/testing');
  const model = parsePublishedModelCard(publishedCardFixture());
  vi.mocked(getPublishedModels).mockResolvedValue(
    publishedViewPageFixture([model, { ...model, id: 'pending', modelId: 'pending' }]),
  );
  vi.mocked(getPublicCatalogModelPricing).mockResolvedValue({
    status: 'available',
    unavailableModelIds: ['pending'],
    models: [
      modelPricingFixture({
        modelId: model.modelId,
        modelName: model.modelId,
        available: true,
        rows: [{ code: 'image', unit: 'image', priceMicro: '1000000' }],
      }),
    ],
  });
  const response = await GET(
    new Request('https://oneaster.test/api/content-models?locale=en&budget=1to10'),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toMatchObject({
    totalDocs: 1,
    docs: [{ modelId: model.modelId }],
    pricing: { incomplete: true },
  });
});

test('public readiness summary only includes the model identity and the live pricing state', async () => {
  const { parsePublishedModelCard } = await import('../../../../modules/models/server');
  const { publishedCardFixture, publishedViewPageFixture } =
    await import('../../../../modules/models/testing');
  const model = parsePublishedModelCard(publishedCardFixture());
  vi.mocked(getPublishedModels).mockResolvedValue(publishedViewPageFixture([model]));
  vi.mocked(getPublicCatalogModelPricing).mockResolvedValue({ status: 'unavailable' });
  const response = await GET(
    new Request('https://oneaster.test/api/content-models?locale=en&view=readiness'),
  );
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    models: [{ modelId: model.modelId, quote: 'unknown' }],
    hasNextPage: false,
  });
  expect(response.headers.get('Access-Control-Allow-Origin')).toBe('*');
  expect(response.headers.has('Access-Control-Allow-Credentials')).toBe(false);
});

test('a failed tail batch leaves earlier matches visible without sending an unbounded ID list', async () => {
  const { parsePublishedModelCard } = await import('../../../../modules/models/server');
  const { publishedCardFixture, publishedViewPageFixture } =
    await import('../../../../modules/models/testing');
  const model = parsePublishedModelCard(publishedCardFixture());
  const docs = Array.from({ length: 201 }, (_, i) => ({
    ...model,
    id: String(i),
    modelId: String(i),
  }));
  vi.mocked(getPublishedModels).mockImplementation((_, query) => {
    const page = query?.page ?? 1;
    return Promise.resolve({
      ...publishedViewPageFixture(docs.slice((page - 1) * 100, page * 100)),
      page,
      limit: 100,
      totalDocs: 201,
      totalPages: 3,
      hasNextPage: page < 3,
      hasPrevPage: page > 1,
    });
  });
  vi.mocked(getPublicCatalogModelPricing)
    .mockResolvedValueOnce({
      status: 'available',
      models: [
        modelPricingFixture({
          modelId: '0',
          modelName: '0',
          trialKinds: ['text'],
          available: true,
          rows: [{ code: 'image', unit: 'image', priceMicro: '500000' }],
        }),
      ],
      unavailableModelIds: docs.slice(1, 100).map((doc) => doc.modelId),
    })
    .mockResolvedValue({ status: 'unavailable' });
  const response = await GET(
    new Request('https://oneaster.test/api/content-models?locale=en&availableOnly=true'),
  );
  expect(response.status).toBe(200);
  const result = await response.json();
  expect(result).toMatchObject({
    totalDocs: 1,
    docs: [{ modelId: '0' }],
    pricing: { incomplete: true },
  });
  expect(result).not.toHaveProperty('pricing.unavailableModelIds');
});
