'use client';

import { useEffect } from 'react';
import { useInfiniteQuery } from '@tanstack/react-query';
import {
  queryGcTime,
  accountQueryKey,
  useAccountQuery,
  useAccountQueryScope,
} from '../../lib/query';
import { useHistoryReadGate } from './history-query-actions';
import { fetchPlaygroundGeneration } from './history-client';
import type { GenerationDetail, HistoryScope } from './history-contract';
import {
  authorizedHistory,
  historyAutomatic,
  historyError,
  historyQueryKey,
  readHistoryQuery,
  type HistoryValue,
  type HistoryAccountScope,
} from './history-query-state';
import { historyInfiniteOptions, historySnapshot } from './history-infinite';
export type { HistorySnapshot } from './history-infinite';

export function usePlaygroundHistory(target: HistoryScope | null, active = true) {
  const scope = useAccountQueryScope();
  const allowed = authorizedHistory(scope, target);
  const options = historyInfiniteOptions(scope, target, active);
  const capture = useHistoryReadGate(scope, options.queryKey, allowed && active);
  const query = useInfiniteQuery(options, scope.client);
  useHistoryVisibility(scope, options.queryKey, allowed && active);
  const denied = query.data?.pages.some((page) => 'denied' in page) ?? false;
  return {
    snapshot: historySnapshot(query, allowed),
    authorized: allowed && !denied,
    epoch: scope.epoch,
    refresh: () => {
      const valid = capture();
      return valid
        ? query.refetch({ cancelRefetch: false }).then((result) => (valid() ? result : undefined))
        : undefined;
    },
    loadMore: () => {
      const valid = capture();
      return valid && !denied
        ? query
            .fetchNextPage({ cancelRefetch: false })
            .then((result) => (valid() ? result : undefined))
        : undefined;
    },
  };
}

function useHistoryVisibility(
  scope: HistoryAccountScope,
  key: readonly unknown[],
  enabled: boolean,
) {
  useEffect(() => {
    const resource = scope.client.getQueryCache().find({ queryKey: key, exact: true });
    if (!enabled && resource && !resource.isActive())
      void scope.client.cancelQueries({ queryKey: key, exact: true });
  }, [enabled, key, scope.client]);
}

export function usePlaygroundGeneration(target: HistoryScope, id: string) {
  const scope = useAccountQueryScope();
  const allowed = authorizedHistory(scope, target);
  const key = accountQueryKey(scope.epoch, [...historyQueryKey(target), 'detail', id]);
  const capture = useHistoryReadGate(scope, key, allowed);
  const query = useAccountQuery<HistoryValue<GenerationDetail>>({
    queryKey: [...historyQueryKey(target), 'detail', id],
    enabled: (resource) => allowed && historyAutomatic(resource.state.data),
    staleTime: 15000,
    gcTime: queryGcTime(300000),
    queryFn: ({ signal }) =>
      readHistoryQuery(
        scope,
        () => fetchPlaygroundGeneration(target, id, { signal }),
        () =>
          scope.client
            .getQueryCache()
            .find({ queryKey: key, exact: true })
            ?.setState({ data: { denied: true } }),
      ),
  });
  return {
    isFetching: query.isFetching,
    current: () =>
      capture()?.() === true &&
      historyAutomatic(scope.client.getQueryData<HistoryValue<GenerationDetail>>(key)),
    refresh: () => {
      const valid = capture();
      return valid
        ? query.refetch({ cancelRefetch: false }).then((result) => (valid() ? result : undefined))
        : undefined;
    },
    data: allowed && query.data && 'data' in query.data ? query.data.data : undefined,
    error: historyError(query.error),
    authorized: allowed && historyAutomatic(query.data),
  };
}
