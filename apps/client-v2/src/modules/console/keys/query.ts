'use client';

import {
  queryGcTime,
  accountQueryKey,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type { KeysPageData, KeysQuery } from './core-keys-contract';
import { keysParameters, parseKeyModels, parseKeysPage } from './keys-query-contract';

export type KeysInitial = ConsoleQueryInitial<KeysPageData>;

export function keysQueryKey(owner: QueryOwner, input?: KeysQuery) {
  const key = ['account', owner.issuer ?? null, owner.id, 'keys'] as const;
  return input === undefined ? key : [...key, keysParameters(input)];
}

export function useKeysQuery(input: KeysQuery, initial?: KeysInitial, enabled = true) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  const parameters = keysParameters(input);
  const seed =
    initial &&
    !parameters.search &&
    !parameters.model &&
    !parameters.status &&
    parameters.page === (initial.result.ok ? initial.result.data.page : 1) &&
    parameters.size === (initial.result.ok ? initial.result.data.size : 20)
      ? initial
      : undefined;
  return useConsoleQuery({
    enabled,
    queryKey: owner ? keysQueryKey(owner, parameters) : ['account-unconfirmed', 'keys', parameters],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      const search = new URLSearchParams(
        Object.entries(parameters).map(([key, value]) => [key, String(value)]),
      );
      return readQueryResult(`/api/console/keys?${search}`, {
        signal,
        parse: (data) => parseKeysPage(data, parameters),
        init: { headers: ownerHeaders(owner) },
      });
    },
    initial: seed,
    staleTime: 30000,
    gcTime: queryGcTime(300000),
  });
}

export function useKeyModelsQuery() {
  const scope = useAccountQueryScope();
  const { owner } = scope;
  return useConsoleQuery({
    queryKey: owner
      ? ['account', owner.issuer ?? null, owner.id, 'key-models']
      : ['account-unconfirmed', 'key-models'],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      return readQueryResult('/api/console/key-models', {
        signal,
        parse: parseKeyModels,
        init: { headers: ownerHeaders(owner) },
      });
    },
    staleTime: 30000,
    gcTime: queryGcTime(300000),
  });
}

function ownerHeaders(owner: QueryOwner) {
  return {
    'X-OneAster-Owner': owner.id,
    ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
  };
}

export function invalidateKeys(scope: ReturnType<typeof useAccountQueryScope>) {
  if (!scope.enabled || !scope.owner || !scope.capture()()) return Promise.resolve();
  const queryKey = accountQueryKey(scope.epoch, keysQueryKey(scope.owner));
  void scope.client.cancelQueries({ queryKey });
  return scope.client.invalidateQueries({
    queryKey,
    refetchType: 'active',
  });
}
