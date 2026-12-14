import type {
  InfiniteData,
  UseInfiniteQueryOptions,
  UseInfiniteQueryResult,
} from '@tanstack/react-query';
import { queryGcTime, accountQueryKey } from '../../lib/query';
import { fetchPlaygroundHistory, HistoryReadError } from './history-client';
import type { GenerationPage, GenerationSummary, HistoryScope } from './history-contract';
import {
  authorizedHistory,
  historyAutomatic,
  historyError,
  historyQueryKey,
  readHistoryQuery,
  type HistoryAccountScope,
  type HistoryValue,
} from './history-query-state';

type Cursor = { cursor: string; previous: string[] } | undefined;
type Page = HistoryValue<GenerationPage>;
type Options = UseInfiniteQueryOptions<
  Page,
  Error,
  InfiniteData<Page, Cursor>,
  readonly unknown[],
  Cursor
>;
export type HistoryQueryResult = UseInfiniteQueryResult<InfiniteData<Page, Cursor>>;
export interface HistorySnapshot {
  phase: 'signed-out' | 'idle' | 'loading' | 'ready' | 'error';
  items: readonly GenerationSummary[];
  nextCursor: string | null;
  loadingMore: boolean;
  error: HistoryReadError | null;
}

export function historyInfiniteOptions(
  scope: HistoryAccountScope,
  target: HistoryScope | null,
  active: boolean,
): Options {
  const allowed = authorizedHistory(scope, target);
  const key = accountQueryKey(
    scope.epoch,
    target ? historyQueryKey(target) : ['playground-history-unconfirmed'],
  );
  return {
    queryKey: key,
    initialPageParam: undefined,
    enabled: (resource) =>
      allowed && active && resource.state.data?.pages.every(historyAutomatic) !== false,
    staleTime: 15000,
    gcTime: queryGcTime(300000),
    retry: false,
    queryFn: ({ signal, pageParam }) =>
      readHistoryQuery(
        scope,
        () => readPage(target, { signal, pageParam }),
        () =>
          scope.client
            .getQueryCache()
            .find({ queryKey: key, exact: true })
            ?.setState({ data: { pages: [{ denied: true }], pageParams: [undefined] } }),
      ),
    getNextPageParam: (last, _pages, parameter) =>
      'data' in last && last.data.next_cursor
        ? {
            cursor: last.data.next_cursor,
            previous: parameter ? [...parameter.previous, parameter.cursor] : [],
          }
        : undefined,
  };
}

async function readPage(
  target: HistoryScope | null,
  { signal, pageParam }: { signal: AbortSignal; pageParam: Cursor },
) {
  if (!target) throw new HistoryReadError(400);
  const page = await fetchPlaygroundHistory(target, { signal, cursor: pageParam?.cursor });
  if (
    page.next_cursor &&
    (page.next_cursor === pageParam?.cursor || pageParam?.previous.includes(page.next_cursor))
  )
    throw new HistoryReadError(502);
  return page;
}

export function historySnapshot(query: HistoryQueryResult, allowed: boolean): HistorySnapshot {
  const pages = allowed ? query.data?.pages : undefined;
  const denied = pages?.some((page) => 'denied' in page) ?? false;
  const last = pages?.at(-1);
  const error = allowed ? historyError(query.error) : null;
  return {
    phase: historyPhase(query, allowed, error),
    items: historyItems(denied ? undefined : pages),
    nextCursor: !denied && last && 'data' in last ? last.data.next_cursor : null,
    loadingMore: allowed && query.isFetchingNextPage,
    error,
  };
}

function historyPhase(
  query: HistoryQueryResult,
  allowed: boolean,
  error: HistoryReadError | null,
): HistorySnapshot['phase'] {
  if (!allowed) return 'signed-out';
  if (query.isFetching && !query.isFetchingNextPage) return 'loading';
  if (error) return 'error';
  return query.data ? 'ready' : 'idle';
}

function historyItems(pages: readonly Page[] | undefined) {
  const items = new Map<string, GenerationSummary>();
  for (const page of pages ?? [])
    if ('data' in page) for (const item of page.data.items) items.set(item.id, item);
  return [...items.values()];
}
