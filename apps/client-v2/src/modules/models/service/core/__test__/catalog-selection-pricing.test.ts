import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { getPublicCatalogModelPricing, getPublicPricingCatalog } from '../../../server';
import { videoSecondDisplay } from '../../../testing/video-quote';

function videoModel(modelName: string, usd: string) {
  return {
    model_name: modelName,
    enable_groups: ['default'],
    supported_endpoint_types: ['openai-video'],
    pricing: { display: videoSecondDisplay({ '480p': usd }) },
  };
}

function catalogPage(items: unknown[], headers?: HeadersInit) {
  return Response.json({ data: { items, total: items.length, page: 1, size: 100 } }, { headers });
}

beforeEach(() => vi.stubEnv('ONEASTER_API_ORIGIN', 'https://catalog-selection.example'));
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

test('directory batches available quotes, checking only missing IDs and preserving official 404 references', async () => {
  vi.stubEnv(
    'ONEASTER_UNLISTED_OFFICIAL_TOKEN_PRICES',
    JSON.stringify({
      'vendor/official': {
        currency: 'USD',
        unit: 'per_million_tokens',
        rates: { input: '0.3', output: '1.2' },
      },
    }),
  );
  const fetcher = vi.fn((url: URL) => {
    if (!url.pathname.endsWith('/detail')) {
      return Promise.resolve(
        catalogPage([
          videoModel('vendor/video', '0.05'),
          { ...videoModel('vendor/unavailable', '0.09'), pricing: {} },
          videoModel('vendor/other', '0.1'),
        ]),
      );
    }
    const id = url.searchParams.get('model');
    return Promise.resolve(new Response(null, { status: id === 'vendor/failed' ? 503 : 404 }));
  });
  vi.stubGlobal('fetch', fetcher);

  expect(
    await getPublicCatalogModelPricing([
      'vendor/video',
      'vendor/unavailable',
      'vendor/failed',
      'vendor/official',
      'vendor/missing',
      'vendor//invalid',
    ]),
  ).toMatchObject({
    status: 'available',
    models: [
      { modelId: 'vendor/video', directoryPrice: { rate: { priceMicro: '50000' } } },
      { modelId: 'vendor/unavailable', pricingStatus: 'unavailable' },
      { modelId: 'vendor/official', officialTokenPrice: { input: '300000', output: '1200000' } },
    ],
    unavailableModelIds: ['vendor/failed', 'vendor//invalid'],
  });
  expect(fetcher.mock.calls.map(([url]) => url.searchParams.get('model'))).toEqual([
    null,
    'vendor/failed',
    'vendor/official',
    'vendor/missing',
  ]);
});

test('a stalled snapshot releases its request and leaves time for detail pricing', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn((url: URL, init?: RequestInit) => {
    if (url.pathname.endsWith('/detail')) {
      return Promise.resolve(
        Response.json({ data: { model: videoModel('vendor/video', '0.05') } }),
      );
    }
    return new Promise<Response>((_, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new Error('aborted')), { once: true });
    });
  });
  vi.stubGlobal('fetch', fetcher);

  const result = getPublicCatalogModelPricing(['vendor/video']);
  await vi.advanceTimersByTimeAsync(2000);
  expect(await result).toMatchObject({
    status: 'available',
    models: [{ modelId: 'vendor/video' }],
  });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(vi.getTimerCount()).toBe(0);
});

test('a no-store catalog snapshot is fetched again instead of returning the prior quote', async () => {
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
  const fetcher = vi
    .fn()
    .mockResolvedValueOnce(
      catalogPage([videoModel('vendor/video', '0.05')], { 'Cache-Control': 'no-store' }),
    )
    .mockResolvedValueOnce(
      catalogPage([videoModel('vendor/video', '0.04')], { 'Cache-Control': 'no-store' }),
    );
  vi.stubGlobal('fetch', fetcher);
  expect(await getPublicPricingCatalog()).toMatchObject({
    status: 'available',
    models: [{ directoryPrice: { rate: { priceMicro: '50000' } } }],
  });
  expect(await getPublicPricingCatalog()).toMatchObject({
    status: 'available',
    models: [{ directoryPrice: { rate: { priceMicro: '40000' } } }],
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('a delayed catalog page cannot extend an earlier page’s cache lifetime', async () => {
  vi.useFakeTimers();
  vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '30000');
  const fetcher = vi.fn((url: URL) => {
    const page = Number(url.searchParams.get('page'));
    const items =
      page === 1
        ? Array.from({ length: 100 }, (_, index) => videoModel(`vendor/model-${index}`, '0.05'))
        : [videoModel('vendor/model-100', '0.08')];
    const response = Response.json(
      { data: { items, total: 101, page, size: 100 } },
      {
        headers: { 'Cache-Control': page === 1 ? 'max-age=1' : 'max-age=10' },
      },
    );
    if (page === 1) return Promise.resolve(response);
    return new Promise<Response>((resolve) => {
      setTimeout(() => resolve(response), 1500);
    });
  });
  vi.stubGlobal('fetch', fetcher);

  const first = getPublicPricingCatalog();
  await vi.advanceTimersByTimeAsync(1500);
  expect(await first).toMatchObject({ status: 'available' });
  const next = getPublicPricingCatalog();
  await vi.advanceTimersByTimeAsync(1500);
  expect(await next).toMatchObject({ status: 'available' });
  expect(fetcher.mock.calls.map(([url]) => url.searchParams.get('page'))).toEqual(['1', '2', '1']);
});

test.each(['later page rejects', 'later page stalls', 'same page has an invalid entry'] as const)(
  'regression: a confirmed list quote survives when the %s',
  async (failure) => {
    vi.useFakeTimers();
    const fetcher = vi.fn((url: URL) => {
      if (url.pathname.endsWith('/detail'))
        return Promise.resolve(new Response(null, { status: 503 }));
      if (failure === 'same page has an invalid entry') {
        return Promise.resolve(catalogPage([videoModel('vendor/known', '0.068'), null]));
      }
      if (url.searchParams.get('page') === '1') {
        const items = [
          videoModel('vendor/known', '0.068'),
          ...Array.from({ length: 99 }, (_, i) => videoModel(`vendor/unrelated-${i}`, '0.1')),
        ];
        return Promise.resolve(Response.json({ data: { items, page: 1, size: 100, total: 101 } }));
      }
      return failure === 'later page stalls'
        ? new Promise<Response>(() => {})
        : Promise.resolve(new Response(null, { status: 503 }));
    });
    vi.stubGlobal('fetch', fetcher);

    const result = getPublicCatalogModelPricing(['vendor/known', 'vendor/unknown']);
    await vi.advanceTimersByTimeAsync(5000);
    expect(await result).toMatchObject({
      status: 'available',
      models: [{ modelId: 'vendor/known', directoryPrice: { rate: { priceMicro: '68000' } } }],
      unavailableModelIds: ['vendor/unknown'],
    });
    expect(
      fetcher.mock.calls.some(([url]) => url.searchParams.get('model') === 'vendor/known'),
    ).toBe(false);
  },
);

test.each([
  ['public response without a directive', undefined, 'available'],
  ['revalidation required', { 'Cache-Control': 'max-age=1, must-revalidate' }, 'unavailable'],
] as const)(
  'regression: the rate catalog respects its stale policy after a %s',
  async (_, headers, status) => {
    vi.useFakeTimers();
    vi.stubEnv('ONEASTER_API_ORIGIN', `https://stale-${status}.example`);
    vi.stubEnv('ONEASTER_PUBLIC_CACHE_MS', '1000');
    const fetcher = vi
      .fn()
      .mockResolvedValueOnce(catalogPage([videoModel('vendor/current', '0.05')], headers))
      .mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })));
    vi.stubGlobal('fetch', fetcher);

    expect(await getPublicPricingCatalog()).toMatchObject({ status: 'available' });
    await vi.advanceTimersByTimeAsync(1100);
    const result = await getPublicPricingCatalog();
    expect(result.status).toBe(status);
    if (status === 'available') {
      expect(result).toMatchObject({
        models: [{ modelId: 'vendor/current', directoryPrice: { rate: { priceMicro: '50000' } } }],
      });
    }
    await vi.advanceTimersByTimeAsync(5000);
  },
);

test.each([1, 2] as const)(
  'regression: duplicate IDs on page %s require an exact lookup even if another page has a quote',
  async (duplicatesPage) => {
    const fetcher = vi.fn((url: URL) => {
      if (url.pathname.endsWith('/detail')) {
        return Promise.resolve(
          Response.json({ data: { model: videoModel('vendor/duplicate', '0.08') } }),
        );
      }
      const page = Number(url.searchParams.get('page'));
      const entries = page === duplicatesPage ? 2 : 1;
      const items = [
        ...Array.from({ length: entries }, () => videoModel('vendor/duplicate', '0.01')),
        ...Array.from({ length: (page === 1 ? 100 : 2) - entries }, (_, i) =>
          videoModel(`vendor/unrelated-${page}-${i}`, '0.1'),
        ),
      ];
      return Promise.resolve(Response.json({ data: { items, page, size: 100, total: 102 } }));
    });
    vi.stubGlobal('fetch', fetcher);

    expect(await getPublicCatalogModelPricing(['vendor/duplicate'])).toMatchObject({
      status: 'available',
      models: [{ modelId: 'vendor/duplicate', directoryPrice: { rate: { priceMicro: '80000' } } }],
    });
  },
);
