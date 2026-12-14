import { act, render, renderHook, waitFor } from '@testing-library/react';
import { createRef } from 'react';
import { onlineManager, type QueryClient } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { PublicQueryProvider, usePublicQueryClient } from '../../../../lib/query';
import { parseModelCard } from '../../service/cms/parse-model-card.server';
import { modelPricingFixture } from '../../testing/model-pricing';
import { publishedCardFixture, publishedViewPageFixture } from '../../testing/published-model';
import { useCatalogPages } from '../use-catalog-pages';

function page(index: number, count = 3) {
  const card = {
    ...parseModelCard(publishedCardFixture()),
    id: `00000000-0000-4000-8000-${String(index).padStart(12, '0')}`,
    name: `Model ${index}`,
    modelId: `model-${index}`,
  };
  return {
    ...publishedViewPageFixture([card], { page: index, limit: 1, totalDocs: count }),
    pricing: { status: 'available', models: [] } as const,
    previews: {},
  };
}
function options(locale = 'en', category = 'text') {
  const initial = page(1);
  return {
    initial,
    pricing: initial.pricing,
    previews: {},
    locale,
    query: { category, limit: 1 },
    dataUpdatedAt: Date.now(),
    enabled: true,
    sentinel: createRef<HTMLDivElement>(),
  };
}
afterEach(() => {
  onlineManager.setOnline(true);
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

test('fresh SSR catalog pages do not reread and identical consumers share a pending parsed page', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const input = options();
  const { result } = renderHook(
    () => ({ first: useCatalogPages(input), second: useCatalogPages(input) }),
    { wrapper: PublicQueryProvider },
  );
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    void result.current.first.load();
    void result.current.second.load();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(
    new URL(requestUrl(fetcher.mock.calls[0][0]), 'https://oneaster.test').searchParams.get('page'),
  ).toBe('2');
  pending.resolve(Response.json(page(2)));
  await waitFor(() =>
    expect(result.current.first.docs.map((item) => item.name)).toEqual(['Model 1', 'Model 2']),
  );
  expect(result.current.second.docs.map((item) => item.name)).toEqual(['Model 1', 'Model 2']);
});

test('browser catalog survives while observed and expires five minutes after its last consumer leaves', async () => {
  vi.useFakeTimers();
  const input = options();
  const clients: QueryClient[] = [];
  function Consumer() {
    clients.push(usePublicQueryClient());
    useCatalogPages(input);
    return null;
  }
  const view = render(<Consumer />, { wrapper: PublicQueryProvider });
  const [client] = clients;
  await act(() => vi.advanceTimersByTimeAsync(300001));
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  view.rerender(<></>);
  await act(() => vi.advanceTimersByTimeAsync(299999));
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  await act(() => vi.advanceTimersByTimeAsync(1));
  expect(client.getQueryCache().getAll()).toHaveLength(0);
});

test('browser catalog cancels a shared pending page only after the last observer leaves', async () => {
  const input = options();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const loads: (() => Promise<void>)[] = [];
  function Consumer() {
    const { load } = useCatalogPages(input);
    loads.push(load);
    return null;
  }
  const view = render(
    <>
      <Consumer key="first" />
      <Consumer key="second" />
    </>,
    { wrapper: PublicQueryProvider },
  );
  const [load] = loads;
  act(() => {
    void load();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const signal = fetcher.mock.calls[0][1]?.signal;
  view.rerender(
    <>
      <Consumer key="first" />
    </>,
  );
  expect(signal?.aborted).toBe(false);
  view.rerender(<></>);
  expect(signal?.aborted).toBe(true);
  pending.resolve(Response.json(page(2)));
  await act(async () => {
    await pending.promise;
  });
});

test.each(['pagination', 'pricing', 'duplicate'])(
  'invalid %s cannot append through the actual Query parser and can be retried',
  async (failure) => {
    const value = page(2);
    let invalid;
    if (failure === 'pagination') invalid = { ...value, page: 3 };
    else if (failure === 'pricing')
      invalid = { ...value, pricing: { status: 'available', models: [{ modelId: 'broken' }] } };
    else invalid = { ...value, docs: page(1).docs };
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json(invalid))
      .mockResolvedValueOnce(Response.json(value));
    vi.stubGlobal('fetch', fetcher);
    const input = options();
    const { result } = renderHook(() => useCatalogPages(input), { wrapper: PublicQueryProvider });
    await act(async () => {
      await result.current.load();
    });
    await waitFor(() => expect(result.current.error).toBe(true));
    expect(result.current.docs.map((item) => item.name)).toEqual(['Model 1']);
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => {
      await result.current.load();
    });
    await waitFor(() =>
      expect(result.current.docs.map((item) => item.name)).toEqual(['Model 1', 'Model 2']),
    );
  },
);

test('filter and locale changes abort the previous page and cannot append its late JSON', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(Response.json(page(2)));
  vi.stubGlobal('fetch', fetcher);
  const original = options();
  const { result, rerender } = renderHook(({ input }) => useCatalogPages(input), {
    initialProps: { input: original },
    wrapper: PublicQueryProvider,
  });
  act(() => {
    void result.current.load();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const signal = fetcher.mock.calls[0][1]?.signal;
  rerender({ input: options('ar', 'image') });
  expect(signal?.aborted).toBe(true);
  pending.resolve(Response.json(page(2)));
  await act(async () => {
    await pending.promise;
  });
  expect(result.current.docs.map((item) => item.name)).toEqual(['Model 1']);
  await act(async () => {
    await result.current.load();
  });
  await waitFor(() => expect(result.current.docs).toHaveLength(2));
  const destination = new URL(requestUrl(fetcher.mock.calls[1][0]), 'https://oneaster.test');
  expect(destination.searchParams.get('locale')).toBe('ar');
  expect(destination.searchParams.get('category')).toBe('image');
});

test('the composite catalog refreshes its Core pricing after thirty seconds on reconnect', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(page(1)));
  vi.stubGlobal('fetch', fetcher);
  const input = options();
  renderHook(() => useCatalogPages(input), { wrapper: PublicQueryProvider });
  onlineManager.setOnline(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(29999);
    onlineManager.setOnline(true);
  });
  expect(fetcher).not.toHaveBeenCalled();
  onlineManager.setOnline(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2);
    onlineManager.setOnline(true);
    await vi.dynamicImportSettled();
  });
  expect(fetcher).toHaveBeenCalledOnce();
});

test('reconnect accepts reordered cached pages instead of reporting a duplicate and retaining stale prices', async () => {
  vi.useFakeTimers();
  const initial = pricedPage(1, 1, '1000000');
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json(pricedPage(2, 2, '2000000')))
    .mockResolvedValueOnce(Response.json(pricedPage(2, 1, '4000000')))
    .mockResolvedValueOnce(Response.json(pricedPage(1, 2, '3000000')));
  vi.stubGlobal('fetch', fetcher);
  const input = { ...options(), initial, pricing: initial.pricing };
  const { result } = renderHook(() => useCatalogPages(input), { wrapper: PublicQueryProvider });
  await act(async () => {
    await result.current.load();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(result.current.docs.map((model) => model.modelId)).toEqual(['model-1', 'model-2']);
  onlineManager.setOnline(false);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(31000);
    onlineManager.setOnline(true);
    await vi.dynamicImportSettled();
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(
    fetcher.mock.calls.map(([request]) =>
      new URL(requestUrl(request), 'https://oneaster.test').searchParams.get('page'),
    ),
  ).toEqual(['2', '1', '2']);
  expect(result.current.loading).toBe(false);
  expect(result.current.error).toBe(false);
  expect(result.current.docs.map((model) => model.modelId)).toEqual(['model-2', 'model-1']);
  expect(result.current.pricing).toMatchObject({
    status: 'available',
    models: [
      { modelId: 'model-2', rows: [{ priceMicro: '4000000' }] },
      { modelId: 'model-1', rows: [{ priceMicro: '3000000' }] },
    ],
  });
});

function pricedPage(modelIndex: number, index: number, priceMicro: string) {
  return {
    ...page(index, 2),
    docs: page(modelIndex, 2).docs,
    pricing: {
      status: 'available' as const,
      models: [
        modelPricingFixture({
          modelId: `model-${modelIndex}`,
          modelName: `Model ${modelIndex}`,
          available: true,
          rows: [{ code: 'input', unit: 'million_tokens', priceMicro }],
        }),
      ],
    },
  };
}

function requestUrl(input: RequestInfo | URL) {
  if (typeof input === 'string') return input;
  return input instanceof URL ? input.href : input.url;
}
