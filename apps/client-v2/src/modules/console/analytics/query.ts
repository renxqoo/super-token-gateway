'use client';

import {
  queryGcTime,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import type { AuthError } from '../../auth';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type { AnalyticsQuery, CoreAnalyticsData } from './core-analytics-contract';
import {
  parseAnalyticsData,
  parseAnalyticsPage,
  sameAnalyticsQuery,
} from './analytics-query-contract';
import { analyticsQueryKey } from './cache';

export type AnalyticsInitial = ConsoleQueryInitial<CoreAnalyticsData> & { query: AnalyticsQuery };

function analyticsRead(input: AnalyticsQuery, owner: QueryOwner, view?: 'logs') {
  const parameters = new URLSearchParams({
    from: input.from,
    to: input.to,
    page: String(input.page),
    size: String(input.size),
    ...(input.model ? { model: input.model } : {}),
    ...(view ? { view } : {}),
  });
  return {
    path: `/api/console/analytics?${parameters}`,
    init: {
      headers: {
        'X-OneAster-Owner': owner.id,
        ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
      },
    },
  };
}

export function useAnalyticsQuery(input: AnalyticsQuery, initial?: AnalyticsInitial) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  return useConsoleQuery({
    queryKey: [...(owner ? analyticsQueryKey(owner) : ['account-unconfirmed', 'analytics']), input],
    queryFn: async ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      const { path, init } = analyticsRead(input, owner);
      const data = await readQueryResult(path, {
        signal,
        retry: false,
        parse: (value) => parseAnalyticsData(value, input),
        init,
      });
      if (
        !data.trend.ok &&
        ['unauthenticated', 'session-changed', 'forbidden'].includes(data.trend.error.kind)
      )
        throw new QueryReadError(data.trend.error);
      return data;
    },
    initial: initial && sameAnalyticsQuery(input, initial.query) ? initial : undefined,
    staleTime: 30000,
    gcTime: queryGcTime(300000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

function useAnalyticsLogsPage(input: AnalyticsQuery, enabled: boolean) {
  const { owner } = useAccountQueryScope();
  return useConsoleQuery({
    enabled: enabled && !!owner,
    queryKey: [
      ...(owner ? analyticsQueryKey(owner) : ['account-unconfirmed', 'analytics']),
      'logs',
      input,
    ],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      const { path, init } = analyticsRead(input, owner, 'logs');
      return readQueryResult(path, {
        signal,
        retry: false,
        parse: (value) => parseAnalyticsPage(value, input.size),
        init,
      });
    },
    staleTime: 30000,
    gcTime: queryGcTime(300000),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  });
}

function isRestrictedAnalytics(error: AuthError | null) {
  return (
    error?.kind === 'unauthenticated' ||
    error?.kind === 'session-changed' ||
    error?.kind === 'forbidden' ||
    error?.httpStatus === 404
  );
}

export function useUsageAnalyticsData(query: AnalyticsQuery, initial: AnalyticsInitial) {
  const baseQuery = { ...query, page: initial.query.page, size: initial.query.size };
  const additionalPage = !sameAnalyticsQuery(query, baseQuery);
  const primary = useAnalyticsQuery(baseQuery, initial);
  const logsPage = useAnalyticsLogsPage(query, additionalPage);
  const pageError = additionalPage ? logsPage.error : null;
  const restricted = [primary.error, pageError].find(isRestrictedAnalytics);
  const data = restricted ? undefined : primary.data;
  return {
    baseQuery,
    data,
    error: restricted ?? primary.error ?? primary.data?.recordsError ?? pageError,
    pending: primary.isFetching || (additionalPage && logsPage.isFetching),
    logData: selectLogData(data, query, additionalPage && (logsPage.data ?? null)),
    refreshOverview: primary.refresh,
    refresh: () => {
      void primary.refresh();
      if (additionalPage) void logsPage.refresh();
    },
  };
}

function selectLogData(
  data: CoreAnalyticsData | undefined,
  query: AnalyticsQuery,
  additionalPage: ReturnType<typeof parseAnalyticsPage> | null | false,
) {
  if (!data || data.recordsError || additionalPage === null) return null;
  return additionalPage ? { ...data, ...additionalPage, query } : data;
}
