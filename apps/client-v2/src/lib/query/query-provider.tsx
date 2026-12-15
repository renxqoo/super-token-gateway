'use client';

import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react';
import { QueryClientProvider, useQuery, type UseQueryOptions } from '@tanstack/react-query';
import { createQueryClient, disposeQueryClient } from './query-client';
import {
  createAccountQueryScope,
  accountQueryKey,
  type AccountInitialData,
  type AccountQuerySource,
} from './account-query-scope';
import { QueryReadError } from './query-error';

const AccountContext = createContext<ReturnType<typeof createAccountQueryScope> | null>(null);
const PublicContext = createContext<ReturnType<typeof createQueryClient> | null>(null);

export function AccountQueryProvider({
  source,
  children,
}: {
  source: AccountQuerySource;
  children: ReactNode;
}) {
  const [scope] = useState(() => createAccountQueryScope(source));
  const current = useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot);
  return (
    <AccountContext value={scope}>
      <QueryClientProvider client={current.client}>{children}</QueryClientProvider>
    </AccountContext>
  );
}

export function useAccountQueryScope() {
  const scope = useContext(AccountContext);
  if (!scope) throw new Error('Account query context is unavailable');
  const current = useSyncExternalStore(scope.subscribe, scope.getSnapshot, scope.getSnapshot);
  return useMemo(
    () => ({
      ...current,
      capture: () => scope.capture(current),
      rejectIdentity: scope.rejectIdentity,
      captureRecoveryConfirmation: scope.captureRecoveryConfirmation,
      recoverIdentity: scope.recoverIdentity,
      initialData: scope.initialData,
    }),
    [current, scope],
  );
}

export type AccountQueryOptions<T, TData = T> = Omit<
  UseQueryOptions<T, QueryReadError, TData>,
  'initialData' | 'initialDataUpdatedAt'
> & {
  initialData?: AccountInitialData<T>;
};

export function useAccountQuery<T, TData = T>(options: AccountQueryOptions<T, TData>) {
  const scope = useAccountQueryScope();
  const { initialData: payload, enabled = true, placeholderData, ...query } = options;
  const key = scope.enabled
    ? accountQueryKey(scope.epoch, query.queryKey)
    : ['account-unconfirmed', scope.epoch, ...query.queryKey];
  const seed = accountInitialSeed(scope, payload, key);
  const current = scope.capture();
  const { queryFn } = query;
  const result = useQuery(
    {
      ...query,
      ...seed,
      queryKey: key,
      placeholderData: (previousData, previousQuery) => {
        let value;
        if (
          current() &&
          previousQuery?.queryKey[0] === 'account-scope' &&
          previousQuery.queryKey[1] === scope.epoch
        )
          value = isPlaceholderFunction<typeof previousData, typeof previousQuery>(placeholderData)
            ? placeholderData(previousData, previousQuery)
            : placeholderData;
        return value;
      },
      queryFn:
        typeof queryFn === 'function'
          ? (context) => {
              if (!current()) throw new QueryReadError({ kind: 'aborted' });
              return queryFn(context);
            }
          : queryFn,
      enabled: scope.enabled ? enabled : false,
    },
    scope.client,
  );
  return {
    ...result,
    data: scope.enabled ? result.data : undefined,
    error: scope.enabled ? result.error : null,
    isLoading: scope.enabled && result.isLoading,
    isFetching: scope.enabled && result.isFetching,
    isError: scope.enabled && result.isError,
    isSuccess: scope.enabled && result.isSuccess,
    isPending: !scope.enabled || result.isPending,
    isRefetching: scope.enabled && result.isRefetching,
    status: scope.enabled ? result.status : ('pending' as const),
    fetchStatus: scope.enabled ? result.fetchStatus : ('idle' as const),
  };
}

function isPlaceholderFunction<TData, TQuery>(
  value: TData | ((data: TData, query: TQuery) => TData),
): value is (data: TData, query: TQuery) => TData {
  return typeof value === 'function';
}

export function PublicQueryProvider({ children }: { children: ReactNode }) {
  const [client] = useState(createQueryClient);
  const leases = useRef({ count: 0 });
  useEffect(() => {
    const lease = leases.current;
    lease.count++;
    return () => {
      lease.count--;
      queueMicrotask(() => {
        if (lease.count === 0) disposeQueryClient(client);
      });
    };
  }, [client]);
  return (
    <PublicContext value={client}>
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    </PublicContext>
  );
}

export function usePublicQueryClient() {
  const client = useContext(PublicContext);
  if (!client) throw new Error('Public query context is unavailable');
  return client;
}

function accountInitialSeed<T>(
  scope: ReturnType<typeof useAccountQueryScope>,
  payload: AccountInitialData<T> | undefined,
  key: readonly unknown[],
) {
  const existing = scope.client.getQueryState(key);
  if (existing && (existing.dataUpdatedAt > 0 || existing.errorUpdatedAt > 0)) return null;
  return scope.initialData(payload);
}
