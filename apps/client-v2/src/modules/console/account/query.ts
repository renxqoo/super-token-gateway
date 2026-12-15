'use client';

import { useEffect, useLayoutEffect, useRef } from 'react';
import { hashKey, type QueryFunction } from '@tanstack/react-query';
import {
  accountQueryKey,
  QueryReadError,
  useAccountQuery,
  useAccountQueryScope,
  type AccountQueryOptions,
  type QueryOwner,
} from '../../../lib/query';
import type { AuthError, AuthResult } from '../../auth';
import { useConsoleRecovery } from './console-recovery';

export interface ConsoleQueryInitial<T> {
  owner: QueryOwner;
  result: AuthResult<T>;
  dataUpdatedAt: number;
}

type ConsoleQueryData<T> = { data: T } | { denied: true };
type Scope = ReturnType<typeof useAccountQueryScope>;
const consumedSeeds = new WeakMap<object, WeakSet<object>>();
type Options<T> = Pick<
  AccountQueryOptions<ConsoleQueryData<T>>,
  | 'enabled'
  | 'queryKey'
  | 'staleTime'
  | 'gcTime'
  | 'refetchOnWindowFocus'
  | 'refetchOnReconnect'
  | 'refetchOnMount'
  | 'placeholderData'
  | 'refetchInterval'
  | 'refetchIntervalInBackground'
> & {
  queryFn: QueryFunction<T>;
  initial?: ConsoleQueryInitial<T>;
};

class ConsoleReadError extends QueryReadError {
  readonly denied: boolean;
  readonly automatic: boolean;

  constructor(error: AuthError, previous?: unknown) {
    super(error);
    this.denied = denied(error) || (previous instanceof ConsoleReadError && previous.denied);
    this.automatic = !this.denied;
  }
}

function denied(error: AuthError) {
  return (
    error.kind === 'unauthenticated' ||
    error.kind === 'session-changed' ||
    (error.kind === 'forbidden' && error.upstreamCode !== 'origin_denied') ||
    error.httpStatus === 404
  );
}

export function useConsoleQuery<T>({ initial, queryFn, ...options }: Options<T>) {
  const scope = useAccountQueryScope();
  const recover = useConsoleRecovery();
  const key = accountQueryKey(scope.epoch, options.queryKey);
  const accepted = pendingConsoleSeed(scope, key, initial);
  const serverError = accepted && !accepted.result.ok ? accepted.result.error : null;
  const read = consoleQueryRead(scope, key, queryFn);
  const query = useAccountQuery<ConsoleQueryData<T>>({
    ...options,
    initialData: accepted?.result.ok
      ? {
          owner: accepted.owner,
          data: { data: accepted.result.data },
          dataUpdatedAt: accepted.dataUpdatedAt,
        }
      : undefined,
    enabled: (resource) =>
      (typeof options.enabled === 'function'
        ? options.enabled(resource)
        : options.enabled !== false) &&
      automatic(resource.state.error, accepted, resource.state.data),
    retryOnMount: accepted?.result.ok === false ? false : undefined,
    refetchOnMount: accepted?.result.ok === false ? false : options.refetchOnMount,
    queryFn: read,
  });
  const refresh = useConsoleRefresh(scope, key, {
    enabled: options.enabled,
    queryFn: read,
  });
  useConsoleQuerySeed(scope, key, accepted);
  const error = serverError ?? query.error;
  useConsoleQueryRecovery(error, scope, recover);
  return {
    ...query,
    data: serverError && denied(serverError) ? undefined : unwrapData(query.data),
    error,
    refresh,
    reject: consoleQueryReject(scope, key, recover),
  };
}

interface ConsoleRefreshResult<T> {
  data: ConsoleQueryData<T> | undefined;
  error: QueryReadError | null;
}
interface RefreshReceipt<T> {
  keyHash: string;
  current: () => boolean;
  allowed: () => boolean;
  businessEnabled: boolean;
  read: () => Promise<ConsoleRefreshResult<T>>;
  token: object;
}

function useConsoleRefresh<T>(
  scope: Scope,
  key: readonly unknown[],
  {
    enabled,
    queryFn,
  }: {
    enabled: Options<T>['enabled'];
    queryFn: QueryFunction<ConsoleQueryData<T>>;
  },
): () => Promise<{ data: T | undefined; error: AuthError | null } | undefined> | undefined {
  const committed = useRef<RefreshReceipt<T> | null>(null);
  const keyHash = hashKey(key);
  const current = scope.capture();
  useLayoutEffect(() => {
    const gate = consoleRefreshGate(scope, key, enabled);
    const previous = committed.current;
    committed.current = {
      ...gate,
      read: consoleRefreshRead(scope, key, queryFn),
      token:
        previous?.keyHash === keyHash &&
        previous.current() &&
        current() &&
        previous.businessEnabled === gate.businessEnabled
          ? previous.token
          : {},
    };
  });
  useLayoutEffect(
    () => () => {
      committed.current = null;
    },
    [],
  );
  return () => refreshConsoleReceipt(() => committed.current, keyHash, current);
}

function consoleRefreshGate<T>(
  scope: Scope,
  key: readonly unknown[],
  enabled: Options<T>['enabled'],
) {
  const allowed = () => {
    const resource = scope.client
      .getQueryCache()
      .find<ConsoleQueryData<T>, QueryReadError>({ queryKey: key, exact: true });
    return typeof enabled === 'function' ? !!resource && enabled(resource) : enabled !== false;
  };
  return { keyHash: hashKey(key), current: scope.capture(), allowed, businessEnabled: allowed() };
}

function refreshConsoleReceipt<T>(
  latestReceipt: () => RefreshReceipt<T> | null,
  keyHash: string,
  current: () => boolean,
) {
  const receipt = latestReceipt();
  return receipt?.keyHash === keyHash && current() && receipt.current() && receipt.allowed()
    ? receipt.read().then((result) => {
        const latest = latestReceipt();
        return latest?.token === receipt.token && current() && latest.current() && latest.allowed()
          ? { data: unwrapData(result.data), error: result.error }
          : undefined;
      })
    : undefined;
}

function consoleRefreshRead<T>(
  scope: Scope,
  key: readonly unknown[],
  queryFn: QueryFunction<ConsoleQueryData<T>>,
) {
  return async () => {
    const resource = scope.client
      .getQueryCache()
      .build<ConsoleQueryData<T>, QueryReadError>(scope.client, { queryKey: key, queryFn });
    await resource
      .fetch({ ...resource.options, queryFn }, { cancelRefetch: false })
      .catch(() => {});
    return { data: resource.state.data, error: resource.state.error };
  };
}

function consoleQueryReject(
  scope: Scope,
  key: readonly unknown[],
  recover: ReturnType<typeof useConsoleRecovery>,
) {
  return (error: AuthError) => {
    if (!denied(error) || !scope.capture()()) return;
    if (rejectConsoleIdentity(error, scope, recover)) return;
    const resource = scope.client
      .getQueryCache()
      .find<ConsoleQueryData<unknown>, QueryReadError>({ queryKey: key, exact: true });
    if (!resource) return;
    void scope.client.cancelQueries({ queryKey: key, exact: true });
    resource.setState({
      data: { denied: true },
      error: new ConsoleReadError(error, resource.state.error),
      errorUpdatedAt: Date.now(),
      status: 'error',
      fetchStatus: 'idle',
    });
  };
}

function pendingConsoleSeed<T>(
  scope: Scope,
  key: readonly unknown[],
  initial: ConsoleQueryInitial<T> | undefined,
) {
  if (
    !initial ||
    !scope.initialData({
      owner: initial.owner,
      data: initial.result,
      dataUpdatedAt: initial.dataUpdatedAt,
    })
  )
    return null;
  const resource = scope.client.getQueryCache().find({ queryKey: key, exact: true });
  return resource && consumedSeeds.get(resource)?.has(initial.result) ? null : initial;
}

function automatic<T>(
  error: unknown,
  initial: ConsoleQueryInitial<T> | null,
  data: ConsoleQueryData<T> | undefined,
) {
  if (data && 'denied' in data) return false;
  if (error instanceof ConsoleReadError) return error.automatic;
  return initial?.result.ok !== false || data !== undefined;
}

function unwrapData<T>(data: ConsoleQueryData<T> | undefined) {
  return data && 'data' in data ? data.data : undefined;
}

function consoleQueryRead<T>(
  scope: Scope,
  key: readonly unknown[],
  read: QueryFunction<T>,
): QueryFunction<ConsoleQueryData<T>> {
  const current = scope.capture();
  return async (context) => {
    if (!current()) throw new QueryReadError({ kind: 'aborted' });
    try {
      return { data: await read(context) };
    } catch (error) {
      if (!(error instanceof QueryReadError)) throw error;
      const resource = scope.client
        .getQueryCache()
        .find<ConsoleQueryData<T>, QueryReadError>({ queryKey: key, exact: true });
      const failure = new ConsoleReadError(error, resource?.state.error);
      if (failure.denied) resource?.setState({ data: { denied: true } });
      throw failure;
    }
  };
}

function useConsoleQuerySeed<T>(
  scope: Scope,
  key: readonly unknown[],
  initial: ConsoleQueryInitial<T> | null,
) {
  useLayoutEffect(() => {
    if (!scope.capture()() || !initial) return;
    const resource = scope.client
      .getQueryCache()
      .find<ConsoleQueryData<T>, QueryReadError>({ queryKey: key, exact: true });
    if (!resource) return;
    let consumed = consumedSeeds.get(resource);
    if (consumed?.has(initial.result)) return;
    if (!consumed) {
      consumed = new WeakSet<object>();
      consumedSeeds.set(resource, consumed);
    }
    consumed.add(initial.result);
    if (!initial.result.ok) {
      void scope.client.cancelQueries({ queryKey: key, exact: true });
      const error = new ConsoleReadError(initial.result.error, resource.state.error);
      resource.setState({
        ...(error.denied ? { data: { denied: true } } : {}),
        error,
        errorUpdatedAt: initial.dataUpdatedAt,
        status: 'error',
        fetchStatus: 'idle',
      });
    } else if (
      !(resource.state.data && 'denied' in resource.state.data) &&
      initial.dataUpdatedAt >=
        Math.max(resource.state.dataUpdatedAt, resource.state.errorUpdatedAt) &&
      scope.initialData({
        owner: initial.owner,
        data: initial.result.data,
        dataUpdatedAt: initial.dataUpdatedAt,
      })
    ) {
      scope.client.setQueryData(
        key,
        { data: initial.result.data },
        { updatedAt: initial.dataUpdatedAt },
      );
    }
  }, [initial, key, scope]);
}

function useConsoleQueryRecovery(
  error: AuthError | null,
  scope: Scope,
  recover: ReturnType<typeof useConsoleRecovery>,
) {
  useEffect(() => {
    if (error && scope.capture()()) rejectConsoleIdentity(error, scope, recover);
  }, [error, recover, scope]);
}

function rejectConsoleIdentity(
  reason: AuthError,
  scope: Scope,
  recover: ReturnType<typeof useConsoleRecovery>,
) {
  if (reason.kind !== 'unauthenticated' && reason.kind !== 'session-changed') return false;
  const confirm = scope.rejectIdentity();
  if (scope.recoverIdentity)
    void scope.recoverIdentity(recover ? () => recover(reason) : undefined).catch(() => {});
  else if (recover) void confirmRecovery(recover, reason, confirm);
  return true;
}

async function confirmRecovery(
  recover: NonNullable<ReturnType<typeof useConsoleRecovery>>,
  error: AuthError,
  confirm: () => void,
) {
  try {
    await recover(error);
    confirm();
  } catch {}
}
