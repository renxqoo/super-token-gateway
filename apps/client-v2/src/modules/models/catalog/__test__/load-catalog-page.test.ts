import { modelPricingFixture } from '../../testing/model-pricing';
import { afterEach, expect, test, vi } from 'vitest';
import { loadCatalogPage } from '../load-catalog-page';
import { parseModelCard } from '../../service/cms/parse-model-card.server';
import { publishedCardFixture, publishedViewPageFixture } from '../../testing/published-model';

test.each(['2000000', '0', '-1', '01', 2000000])(
  'official references survive pagination only as valid micro amounts: %j',
  async (officialPriceMicro) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ...page(),
          pricing: {
            status: 'available',
            models: [
              pricingPayload({
                modelId: 'model',
                modelName: 'model',
                available: true,
                rows: [
                  {
                    code: 'input-0',
                    unit: 'million_tokens',
                    priceMicro: '900000',
                    tokenDirection: 'input',
                    contextRange: { minExclusive: 0, maxInclusive: 272000 },
                    officialPriceMicro,
                  },
                ],
              }),
            ],
          },
        }),
      ),
    );
    const result = loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal);
    if (officialPriceMicro === '2000000' || officialPriceMicro === '0') {
      expect((await result).pricing).toMatchObject({
        models: [{ rows: [{ officialPriceMicro }] }],
      });
    } else await expect(result).rejects.toThrow();
  },
);
afterEach(() => vi.unstubAllGlobals());
function page() {
  return {
    previews: {},
    pricing: { status: 'available', models: [] },
    ...publishedViewPageFixture([parseModelCard(publishedCardFixture())], {
      page: 2,
      limit: 1,
      totalDocs: 3,
    }),
  };
}

test.each([
  { minExclusive: 0, maxInclusive: 272000 },
  { minExclusive: 272000 },
  { minExclusive: -1, maxInclusive: 272000 },
  { minExclusive: 272000, maxInclusive: 272000 },
  { minExclusive: 9007199254740992 },
])('context pricing survives pagination only with valid token bounds: %j', async (contextRange) => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...page(),
        pricing: {
          status: 'available',
          models: [
            pricingPayload({
              modelId: 'model',
              modelName: 'model',
              available: true,
              rows: [
                {
                  code: 'input-1',
                  unit: 'million_tokens',
                  tokenDirection: 'input',
                  priceMicro: '900000',
                  contextRange,
                },
              ],
            }),
          ],
        },
      }),
    ),
  );
  const result = loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal);
  if (
    contextRange.minExclusive === 0 ||
    (contextRange.minExclusive === 272000 && contextRange.maxInclusive === undefined)
  ) {
    expect((await result).pricing).toMatchObject({
      models: [{ rows: [{ tokenDirection: 'input', contextRange }] }],
    });
  } else await expect(result).rejects.toThrow();
});

test('pagination preserves an exact video starting rate and its billing unit', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...page(),
        pricing: {
          status: 'available',
          unavailableModelIds: ['vendor/failed'],
          models: [
            {
              modelId: 'vendor/video',
              modelName: 'vendor/video',
              available: true,
              pricingStatus: 'available',
              rows: [],
              summaries: [],
              directoryPrice: {
                kind: 'details',
                discount: 0.999,
                minimum: { unit: 'second', unitQuantity: '1', priceCredits: '0.00003' },
              },
            },
          ],
        },
      }),
    ),
  );
  const result = await loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal);
  expect(result.pricing).toMatchObject({
    status: 'available',
    unavailableModelIds: ['vendor/failed'],
    models: [
      {
        modelId: 'vendor/video',
        directoryPrice: {
          kind: 'details',
          discount: 0.999,
          minimum: { unit: 'second', unitQuantity: '1', priceCredits: '0.00003' },
        },
      },
    ],
  });
});

test('page requests preserve search and type and forward cancellation to the same-origin BFF', async () => {
  const fetchPage = vi.fn().mockResolvedValue(Response.json(page()));
  vi.stubGlobal('fetch', fetchPage);
  const controller = new AbortController();
  const result = await loadCatalogPage(
    'zh',
    { search: 'a & b', category: 'image', page: 2, limit: 1 },
    controller.signal,
  );
  expect(fetchPage.mock.calls[0][0]).toBe(
    '/api/content-models?search=a+%26+b&category=image&page=2&limit=1&locale=zh',
  );
  expect(fetchPage.mock.calls[0][1]).toMatchObject({
    cache: 'no-store',
    signal: controller.signal,
  });
  expect(new Headers(fetchPage.mock.calls[0][1]?.headers).get('Accept-Language')).toBe('zh');
  expect(result.page).toBe(2);
  expect(result.docs[0]?.name).toBe('Local Demo Orion');
});

test.each([{ page: 3 }, { limit: 2 }, { hasNextPage: false }, { totalPages: 1 }, { docs: [] }])(
  'inconsistent responses do not append the wrong page: %j',
  async (change) => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ ...page(), ...change })));
    await expect(
      loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal),
    ).rejects.toThrow();
  },
);

test('HTTP failure and malformed models remain retryable failures instead of empty success', async () => {
  const fetchPage = vi
    .fn()
    .mockResolvedValueOnce(new Response('', { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...page(), docs: [{ name: 'Invalid' }] }));
  vi.stubGlobal('fetch', fetchPage);
  for (let attempt = 0; attempt < 2; attempt++)
    await expect(
      loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal),
    ).rejects.toThrow();
});

test('malformed pricing cannot enter the shared price table through pagination', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...page(),
        previews: {},
        pricing: {
          status: 'available',
          models: [
            pricingPayload({
              modelId: 'bad',
              modelName: 'bad',
              available: true,
              priceVersion: 1,
              rows: [{ code: 'input', unit: 'million_tokens', priceMicro: '-8000' }],
            }),
          ],
        },
      }),
    ),
  );
  await expect(
    loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal),
  ).rejects.toThrow();
});

test.each(['70000', '-1', '01', 70000])(
  'pagination preserves valid standard prices and rejects malformed value %j',
  async (standardPriceMicro) => {
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        Response.json({
          ...page(),
          pricing: {
            status: 'available',
            models: [
              pricingPayload({
                modelId: 'model',
                modelName: 'model',
                available: true,
                priceVersion: 1,
                rows: [{ code: 'image', unit: 'image', priceMicro: '35000', standardPriceMicro }],
              }),
            ],
          },
        }),
      ),
    );
    const result = loadCatalogPage('en', { page: 2, limit: 1 }, new AbortController().signal);
    if (standardPriceMicro === '70000') {
      expect((await result).pricing).toMatchObject({
        status: 'available',
        models: [{ rows: [{ priceMicro: '35000', standardPriceMicro: '70000' }] }],
      });
    } else await expect(result).rejects.toThrow();
  },
);

function pricingPayload(value: {
  rows: readonly Record<string, unknown>[];
  modelId: string;
  modelName: string;
  available: boolean;
  priceVersion?: number;
}) {
  const unit = value.rows[0]?.unit === 'image' ? 'image' : 'million_tokens';
  const prepared = modelPricingFixture({
    ...value,
    rows: [{ code: 'fixture', unit, priceMicro: '900000' }],
  });
  return { ...prepared, rows: [{ ...prepared.rows[0], ...value.rows[0] }] };
}

test('a filtered next page preserves the cross-page partial pricing notice independently of row errors', async () => {
  vi.stubGlobal(
    'fetch',
    vi.fn().mockResolvedValue(
      Response.json({
        ...page(),
        pricing: { status: 'available', models: [], incomplete: true },
      }),
    ),
  );
  const next = await loadCatalogPage(
    'en',
    { budget: 'under1', page: 2, limit: 1 },
    new AbortController().signal,
  );
  expect(next.pricing).toMatchObject({ status: 'available', incomplete: true });
});
