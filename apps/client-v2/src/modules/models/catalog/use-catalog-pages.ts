import { useCallback, useEffect, useState, type RefObject } from 'react';
import {
  infiniteQueryOptions,
  useInfiniteQuery,
  type QueryClient,
  type InfiniteData,
} from '@tanstack/react-query';
import {
  queryGcTime,
  QueryReadError,
  runQueryRead,
  usePublicQueryClient,
} from '../../../lib/query';
import type {
  PublishedContentPage,
  PublishedModelCard,
  PublishedModelsQuery,
} from '../published-model-contract';
import type { CoreModelPricing, PublicModelPricing } from '../public-model-pricing-contract';
import type { CatalogModelPreviews } from './catalog-model-preview';
import type { CatalogPage } from './catalog-page';

interface Options {
  initial: PublishedContentPage<PublishedModelCard>;
  dataUpdatedAt?: number;
  pricing: PublicModelPricing;
  previews: CatalogModelPreviews;
  locale: string;
  query: PublishedModelsQuery;
  enabled: boolean;
  sentinel: RefObject<HTMLDivElement | null>;
}

export function useCatalogPages(options: Options) {
  const client = usePublicQueryClient();
  const [mountedAt] = useState(Date.now);
  const [automatic, setAutomatic] = useState(false);
  const result = useInfiniteQuery(
    catalogOptions({ ...options, dataUpdatedAt: options.dataUpdatedAt ?? mountedAt }, client),
    client,
  );
  const { enabled, sentinel, initial, pricing, previews } = options;
  const { isFetching, isError, hasNextPage, fetchNextPage } = result;
  const load = useCallback(async () => {
    if (!enabled || isFetching || !hasNextPage) return;
    setAutomatic(true);
    await fetchNextPage({ cancelRefetch: false });
  }, [enabled, isFetching, hasNextPage, fetchNextPage]);
  useAutomaticPages({
    active: enabled && automatic && !isFetching && !isError && hasNextPage,
    sentinel,
    load,
  });
  return {
    ...catalogState(result.data.pages, { ...initial, pricing, previews }),
    loading: isFetching,
    error: isError,
    load,
  };
}

function catalogOptions(
  {
    initial,
    dataUpdatedAt,
    pricing,
    previews,
    locale,
    query,
    enabled,
  }: Options & { dataUpdatedAt: number },
  client: QueryClient,
) {
  const queryKey = [
    'public',
    'models',
    'catalog',
    locale,
    { ...query, page: initial.page, limit: initial.limit },
    dataUpdatedAt,
  ] as const;
  return infiniteQueryOptions({
    queryKey,
    initialPageParam: initial.page,
    initialData: { pages: [{ ...initial, pricing, previews }], pageParams: [initial.page] },
    initialDataUpdatedAt: dataUpdatedAt,
    enabled,
    staleTime: 30000,
    gcTime: queryGcTime(300000),
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: ({ pageParam, signal }) => {
      const previous = client.getQueryData<InfiniteData<CatalogPage>>(queryKey)?.pages ?? [];
      return readCatalogPage({
        locale,
        query: { ...query, page: pageParam, limit: initial.limit },
        signal,
        previous: previous.at(-1)?.page === pageParam - 1 ? previous : [],
      });
    },
    getNextPageParam: (page) => (page.hasNextPage ? page.page + 1 : undefined),
  });
}

function readCatalogPage({
  locale,
  query,
  signal,
  previous,
}: {
  locale: string;
  query: PublishedModelsQuery;
  signal: AbortSignal;
  previous: CatalogPage[];
}) {
  return runQueryRead(
    async (readSignal) => {
      const { loadCatalogPage } = await import('./load-catalog-page');
      readSignal.throwIfAborted();
      const page = await loadCatalogPage(locale, query, readSignal);
      const ids = new Set(
        previous
          .filter((item) => item.page < page.page)
          .flatMap((item) => item.docs.map((model) => model.id)),
      );
      if (page.docs.length > 0 && page.docs.every((model) => ids.has(model.id)))
        throw new QueryReadError({ kind: 'invalid-response' });
      return page;
    },
    { signal, budgetMs: 15000, retry: false },
  );
}

function catalogState(pages: CatalogPage[], initial: CatalogPage) {
  const errors = new Set<string>();
  const prices = new Map<string, CoreModelPricing>();
  let available = false;
  for (const page of pages) {
    const quotes = page.pricing.status === 'available' ? page.pricing : null;
    const failed = new Set(quotes?.unavailableModelIds);
    for (const model of page.docs) {
      if (!quotes || failed.has(model.modelId)) {
        errors.add(model.modelId);
      } else {
        errors.delete(model.modelId);
        prices.delete(model.modelId);
      }
    }
    if (quotes) {
      available = true;
      for (const quote of quotes.models) prices.set(quote.modelId, quote);
    }
  }
  const pricing: PublicModelPricing = available
    ? {
        status: 'available',
        models: [...prices.values()],
        incomplete: pages.some(
          (page) => page.pricing.status === 'available' && page.pricing.incomplete,
        ),
      }
    : { status: 'unavailable' };
  return {
    page: pages.at(-1) ?? initial,
    docs: [
      ...new Map(pages.flatMap((page) => page.docs).map((model) => [model.id, model])).values(),
    ],
    pricing,
    previews: pages.reduce<CatalogModelPreviews>(
      (previous, page) => ({ ...previous, ...page.previews }),
      {},
    ),
    pricingErrors: [...errors],
  };
}

function useAutomaticPages({
  active,
  sentinel,
  load,
}: {
  active: boolean;
  sentinel: RefObject<HTMLDivElement | null>;
  load: () => Promise<void>;
}) {
  useEffect(() => {
    if (!active || !sentinel.current || typeof IntersectionObserver === 'undefined')
      return () => {};
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) void load();
      },
      { rootMargin: '400px 0px', threshold: 0 },
    );
    observer.observe(sentinel.current);
    return () => observer.disconnect();
  }, [active, sentinel, load]);
}
