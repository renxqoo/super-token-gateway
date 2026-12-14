'use client';

import { useCallback, useEffect, useRef } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
  queryGcTime,
  isQueryCancellation,
  QueryReadError,
  readQueryResult,
  usePublicQueryClient,
} from '../../../lib/query';
import { parseAuthSiteStatus } from '../auth-site-status';
import type { AuthError, AuthResult, AuthSiteStatus } from '../auth-contract';

export function useAuthSiteStatus(initial: AuthResult<AuthSiteStatus>, dataUpdatedAt: number) {
  const client = usePublicQueryClient();
  const active = useRef(false);
  const query = useQuery<AuthSiteStatus, QueryReadError>(
    siteStatusOptions(initial, dataUpdatedAt),
    client,
  );
  useEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
    };
  }, []);
  const cancel = useCallback(() => {
    if (!active.current) return;
    const queryKey = ['public', 'auth', 'site-status', dataUpdatedAt];
    const current = client.getQueryCache().find({ queryKey, exact: true });
    if (current && current.getObserversCount() <= 1)
      void client.cancelQueries({ queryKey, exact: true });
  }, [client, dataUpdatedAt]);
  async function retry(): Promise<AuthResult<AuthSiteStatus>> {
    try {
      const result = await query.refetch({ cancelRefetch: false, throwOnError: true });
      return active.current && result.data
        ? { ok: true, data: result.data }
        : { ok: false, error: { kind: 'aborted' } };
    } catch (error) {
      if (!active.current || isQueryCancellation(error))
        return { ok: false, error: { kind: 'aborted' } };
      return { ok: false, error: publicError(error) };
    }
  }
  let status = initial;
  if (query.error) status = { ok: false, error: publicError(query.error) };
  else if (query.data) status = { ok: true, data: query.data };
  return { status, retry, cancel };
}

function siteStatusOptions(initial: AuthResult<AuthSiteStatus>, dataUpdatedAt: number) {
  return {
    queryKey: ['public', 'auth', 'site-status', dataUpdatedAt],
    queryFn: ({ signal }: { signal: AbortSignal }) => readSiteStatus(signal),
    initialData: initial.ok ? initial.data : undefined,
    initialDataUpdatedAt: dataUpdatedAt,
    enabled: false,
    networkMode: 'always',
    staleTime: 300000,
    gcTime: queryGcTime(300000),
    retry: false,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
  } as const;
}

async function readSiteStatus(signal: AbortSignal) {
  try {
    return await readQueryResult('/api/auth/site-status', { signal, parse: parseAuthSiteStatus });
  } catch (error) {
    throw new QueryReadError(publicError(error));
  }
}

function publicError(error: unknown): AuthError {
  if (!(error instanceof QueryReadError)) return { kind: 'network' };
  const { kind, httpStatus, upstreamCode, retryAfterSeconds, field } = error;
  return { kind, httpStatus, upstreamCode, retryAfterSeconds, field };
}
