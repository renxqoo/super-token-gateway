'use client';

import {
  queryGcTime,
  accountQueryKey,
  QueryReadError,
  readQueryResult,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type {
  SupportBootstrap,
  SupportConversation,
  SupportMode,
  SupportPage,
  SupportQuery,
  SupportReferenceQuery,
  SupportReferenceOption,
  SupportTicket,
} from './support-contract';
import {
  parseSupportBootstrap,
  parseSupportConversation,
  parseSupportReferences,
  parseSupportTickets,
  supportListParameters,
} from './support-query-contract';

export type SupportBootstrapInitial = ConsoleQueryInitial<SupportBootstrap>;
export interface SupportListInitial extends ConsoleQueryInitial<SupportPage<SupportTicket>> {
  mode: SupportMode;
  query: SupportQuery;
}
export interface SupportDetailInitial extends ConsoleQueryInitial<SupportConversation> {
  mode: SupportMode;
  id: string;
  page: number;
}
export function supportQueryKey(owner: QueryOwner) {
  return ['account', owner.issuer ?? null, owner.id, 'support'] as const;
}
export function supportListQueryKey(owner: QueryOwner, mode: SupportMode, query?: SupportQuery) {
  const key = [...supportQueryKey(owner), 'tickets', mode] as const;
  return query ? [...key, supportListParameters(query)] : key;
}
export function supportDetailQueryKey(
  owner: QueryOwner,
  mode: SupportMode,
  input: { id: string; page?: number },
) {
  const key = [...supportQueryKey(owner), 'conversation', mode, input.id] as const;
  return input.page === undefined ? key : [...key, input.page];
}
function ownerHeaders(owner: QueryOwner) {
  return {
    'X-OneAster-Owner': owner.id,
    ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
  };
}
function read<T>(
  path: string,
  owner: QueryOwner | null,
  options: { signal: AbortSignal; parse: (value: unknown) => T | null; input?: object },
) {
  if (!owner) throw new QueryReadError({ kind: 'aborted' });
  const { signal, parse, input } = options;
  const search = input
    ? new URLSearchParams(Object.entries(input).map(([key, value]) => [key, String(value)]))
    : null;
  return readQueryResult(`/api/console/support/${path}${search ? `?${search}` : ''}`, {
    signal,
    parse: (value) => {
      const result = parse(value);
      if (result === null) throw new QueryReadError({ kind: 'invalid-response' });
      return result;
    },
    init: { headers: ownerHeaders(owner) },
  });
}
const automatic = {
  gcTime: queryGcTime(300000),
  refetchOnMount: true,
  refetchOnWindowFocus: true,
  refetchOnReconnect: true,
} as const;
export function useSupportBootstrap(initial?: SupportBootstrapInitial) {
  const { owner } = useAccountQueryScope();
  return useConsoleQuery<SupportBootstrap>({
    ...automatic,
    queryKey: [
      ...(owner ? supportQueryKey(owner) : ['account-unconfirmed', 'support']),
      'bootstrap',
    ],
    queryFn: ({ signal }) => read('bootstrap', owner, { signal, parse: parseSupportBootstrap }),
    initial,
    staleTime: 300000,
    gcTime: queryGcTime(300000),
  });
}
export function useSupportList(
  mode: SupportMode,
  input: SupportQuery,
  options: { initial?: SupportListInitial; enabled?: boolean } = {},
) {
  const { owner } = useAccountQueryScope();
  const { initial, enabled = true } = options;
  const query = supportListParameters(input);
  const seed =
    enabled &&
    initial?.mode === mode &&
    JSON.stringify(supportListParameters(initial.query)) === JSON.stringify(query)
      ? initial
      : undefined;
  return useConsoleQuery<SupportPage<SupportTicket>>({
    ...automatic,
    queryKey: owner
      ? supportListQueryKey(owner, mode, query)
      : ['account-unconfirmed', 'support', 'tickets', mode, query],
    queryFn: ({ signal }) =>
      read('tickets', owner, {
        signal,
        parse: (value) => parseSupportTickets(value, query),
        input: { mode, ...query },
      }),
    initial: seed,
    enabled,
    staleTime: 15000,
  });
}
export function useSupportDetail(
  mode: SupportMode,
  input: { id: string; page: number },
  options: { initial?: SupportDetailInitial; enabled?: boolean } = {},
) {
  const { owner } = useAccountQueryScope();
  const { id, page } = input;
  const { initial, enabled = true } = options;
  const seed =
    enabled && initial?.mode === mode && initial.id === id && initial.page === page
      ? initial
      : undefined;
  return useConsoleQuery<SupportConversation>({
    ...automatic,
    queryKey: owner
      ? supportDetailQueryKey(owner, mode, { id, page })
      : ['account-unconfirmed', 'support', 'conversation', mode, id, page],
    queryFn: ({ signal }) =>
      read(`tickets/${encodeURIComponent(id)}`, owner, {
        signal,
        parse: (value) => parseSupportConversation(value, id, page),
        input: { mode, page },
      }),
    initial: seed,
    enabled,
    staleTime: 5000,
  });
}
export function useSupportReferences(input: SupportReferenceQuery | null) {
  const { owner } = useAccountQueryScope();
  return useConsoleQuery<SupportPage<SupportReferenceOption>>({
    ...automatic,
    queryKey: [
      ...(owner ? supportQueryKey(owner) : ['account-unconfirmed', 'support']),
      'references',
      input,
    ],
    queryFn: ({ signal }) => {
      if (!input) throw new QueryReadError({ kind: 'aborted' });
      return read('references', owner, {
        signal,
        parse: (value) => parseSupportReferences(value, input),
        input,
      });
    },
    enabled: input !== null,
    staleTime: 15000,
  });
}
export async function invalidateSupport(
  scope: ReturnType<typeof useAccountQueryScope>,
  id: string,
) {
  if (!scope.enabled || !scope.owner || !scope.capture()()) return;
  const { owner } = scope;
  const keys = (['user', 'admin'] as const).flatMap((mode) => [
    accountQueryKey(scope.epoch, supportListQueryKey(owner, mode)),
    accountQueryKey(scope.epoch, supportDetailQueryKey(owner, mode, { id })),
  ]);
  for (const queryKey of keys) void scope.client.cancelQueries({ queryKey });
  await Promise.all(
    keys.map((queryKey) => scope.client.invalidateQueries({ queryKey, refetchType: 'active' })),
  );
}
