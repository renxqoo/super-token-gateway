import { modelPricingFixture } from '../../models/testing/pricing';
import { beforeEach, expect, test, vi } from 'vitest';
import { readPricingDirectory } from '../server';
import {
  getPublishedModels,
  getPublicModelPricing,
  getPublicPricingCatalog,
} from '../../models/server';
import { publishedModelViewFixture } from '../../models/testing';
import type { PublishedModelCard } from '../../models';
import { ContentReadError } from '../../../lib/content/server';

vi.mock('../../models/server', () => ({
  getPublishedModels: vi.fn(),
  getPublicModelPricing: vi.fn(),
  getPublicPricingCatalog: vi.fn(),
}));

function model(index: number) {
  return {
    ...publishedModelViewFixture(),
    id: `model-${index}`,
    modelId: `upstream-${index}`,
    slug: `model-${index}`,
    name: `Published model ${index}`,
  };
}
function publication(models: PublishedModelCard[], total = models.length, page = 1) {
  return {
    docs: models,
    page,
    limit: 100,
    totalDocs: total,
    totalPages: Math.ceil(total / 100),
    hasNextPage: page < Math.ceil(total / 100),
    hasPrevPage: page > 1,
    facets: {
      locale: 'en',
      categories: [],
      developers: [],
      tasks: [],
      inputModalities: [],
      outputModalities: [],
      capabilities: [],
    },
  };
}
const quote = modelPricingFixture({
  modelId: 'upstream-0',
  modelName: 'upstream-0',
  available: true,
  priceVersion: 1,
  rows: [
    {
      discounted: false,
      category: 'input' as const,
      discount: null,
      durationPrices: [],
      resolution: null,
      durations: [],
      generateAudio: null,
      code: 'input',
      unit: 'million_tokens' as const,
      priceMicro: '10000',
    },
  ],
});

beforeEach(() => {
  vi.mocked(getPublishedModels).mockReset();
  vi.mocked(getPublicPricingCatalog).mockResolvedValue({ status: 'available', models: [quote] });
  vi.mocked(getPublicModelPricing)
    .mockReset()
    .mockResolvedValue({ status: 'available', models: [] });
});

test('pricing includes published models beyond the first hundred and resolves aliases without Core-only products', async () => {
  vi.mocked(getPublishedModels)
    .mockResolvedValueOnce(
      publication(
        Array.from({ length: 100 }, (_, index) => model(index)),
        101,
      ),
    )
    .mockResolvedValueOnce(publication([model(100)], 101, 2));
  vi.mocked(getPublicPricingCatalog).mockResolvedValue({
    status: 'available',
    models: [quote, { ...quote, modelId: 'core-only', modelName: 'core-only' }],
  });
  vi.mocked(getPublicModelPricing).mockResolvedValue({
    status: 'available',
    models: [{ ...quote, modelId: 'upstream-100', modelName: 'canonical-model' }],
  });
  const result = await readPricingDirectory('en');
  if (result.status !== 'ready') throw new Error('Expected published pricing directory');
  expect(result.entries).toHaveLength(101);
  expect(result.entries[100]).toMatchObject({
    name: 'Published model 100',
    slug: 'model-100',
    price: { modelId: 'upstream-100', modelName: 'canonical-model' },
  });
  expect(result.entries.some((entry) => entry.modelId === 'core-only')).toBe(false);
  expect(result.entries[0].price?.rows[0].priceMicro).toBe('10000');
});

test('missing Core prices retain CMS models without claiming zero-cost products', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publication([model(1), { ...model(2) }]));
  const result = await readPricingDirectory('en');
  expect(result).toMatchObject({
    status: 'ready',
    pricesUnavailable: false,
    entries: [
      { modelId: 'upstream-1', price: undefined },
      { modelId: 'upstream-2', price: undefined },
    ],
  });
});

test('a Core outage retains published product identities and explicitly marks rates unavailable', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publication([model(0)]));
  vi.mocked(getPublicPricingCatalog).mockResolvedValue({ status: 'unavailable' });
  expect(await readPricingDirectory('en')).toMatchObject({
    status: 'ready',
    pricesUnavailable: true,
    entries: [{ name: 'Published model 0', price: undefined }],
  });
});

test('CMS outage does not substitute Core product names and a changing pagination snapshot is rejected', async () => {
  vi.mocked(getPublishedModels).mockRejectedValueOnce(new ContentReadError('unavailable'));
  expect(await readPricingDirectory('en')).toEqual({ status: 'unavailable' });
  vi.mocked(getPublishedModels)
    .mockResolvedValueOnce(
      publication(
        Array.from({ length: 100 }, (_, index) => model(index)),
        101,
      ),
    )
    .mockResolvedValueOnce(publication([model(100)], 102, 2));
  expect(await readPricingDirectory('en')).toEqual({ status: 'unavailable' });
});

test('alias failures preserve direct rates and do not fabricate a price for an unknown alias', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publication([model(0), model(1)]));
  vi.mocked(getPublicModelPricing).mockResolvedValue({ status: 'unavailable' });
  expect(await readPricingDirectory('en')).toMatchObject({
    status: 'ready',
    pricesUnavailable: true,
    entries: [{ price: quote }, { price: undefined }],
  });
});

test('one broken alias does not hide another model’s valid price', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publication([model(1), model(2)]));
  vi.mocked(getPublicModelPricing).mockImplementation((ids) =>
    Promise.resolve(
      ids[0] === 'upstream-1'
        ? {
            status: 'available',
            models: [{ ...quote, modelId: 'upstream-1', modelName: 'canonical-model' }],
          }
        : { status: 'unavailable' },
    ),
  );
  expect(await readPricingDirectory('en')).toMatchObject({
    status: 'ready',
    pricesUnavailable: true,
    entries: [
      { modelId: 'upstream-1', price: { modelName: 'canonical-model' } },
      { modelId: 'upstream-2', price: undefined },
    ],
  });
});

test('regression: a CMS model with trial disabled remains in the pricing directory with its Core quote', async () => {
  vi.mocked(getPublishedModels).mockResolvedValue(publication([{ ...model(0) }]));
  expect(await readPricingDirectory('en')).toMatchObject({
    status: 'ready',
    entries: [{ modelId: 'upstream-0', price: quote }],
  });
});

test('regression: complete pricing starts independent CMS pages together and retains published order', async () => {
  const held = new Map<
    number,
    ReturnType<typeof Promise.withResolvers<ReturnType<typeof publication>>>
  >();
  vi.mocked(getPublishedModels).mockImplementation((_locale, query) => {
    const page = query?.page ?? 1;
    if (page === 1)
      return Promise.resolve(
        publication(
          Array.from({ length: 100 }, (_, i) => model(i)),
          501,
        ),
      );
    const result = Promise.withResolvers<ReturnType<typeof publication>>();
    held.set(page, result);
    return result.promise;
  });
  const reading = readPricingDirectory('en');
  await vi.waitFor(() => expect([...held.keys()]).toEqual([2, 3, 4, 5]));
  for (const page of [5, 3, 4, 2])
    held.get(page)?.resolve(
      publication(
        Array.from({ length: 100 }, (_, i) => model((page - 1) * 100 + i)),
        501,
        page,
      ),
    );
  await vi.waitFor(() => expect(held.has(6)).toBe(true));
  held.get(6)?.resolve(publication([model(500)], 501, 6));
  const result = await reading;
  if (result.status !== 'ready') throw new Error('Expected complete pricing');
  expect(result.entries.map(({ id }) => id)).toEqual(
    Array.from({ length: 501 }, (_, i) => `model-${i}`),
  );
});

test('regression: a repeated CMS page cannot masquerade as a complete pricing directory', async () => {
  vi.mocked(getPublishedModels)
    .mockResolvedValueOnce(
      publication(
        Array.from({ length: 100 }, (_, i) => model(i)),
        101,
      ),
    )
    .mockResolvedValueOnce(publication([model(100)], 101, 1));
  expect(await readPricingDirectory('en')).toEqual({ status: 'unavailable' });
});

test('a single failed pricing status keeps other quotes and offers a retry', async () => {
  vi.mocked(getPublishedModels).mockResolvedValueOnce(publication([model(0), model(1)]));
  vi.mocked(getPublicPricingCatalog).mockResolvedValueOnce({
    status: 'available',
    models: [
      quote,
      { ...quote, modelId: 'upstream-1', modelName: 'upstream-1', pricingStatus: 'unavailable' },
    ],
  });
  expect(await readPricingDirectory('en')).toMatchObject({
    pricesUnavailable: true,
    entries: [
      { priceUnavailable: false, price: { modelName: 'upstream-0' } },
      { priceUnavailable: true },
    ],
  });
});
