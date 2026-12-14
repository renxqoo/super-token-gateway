'use client';

import { useState } from 'react';
import { keepPreviousData } from '@tanstack/react-query';

import {
  queryGcTime,
  accountQueryKey,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { isUuid, isRecord, isSafeIntegerInRange } from '../../../lib/validation';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import { isOrderState, type PaymentOrder } from './payment-contract';
import type { StripeOrderPage, StripeOrderQuery } from './stripe-contract';
import { parsePaymentOrderDto, parseOrderPageDto } from './order-query-contract';
import { billingOwnerHeaders } from './capability-query';
import { isPendingOrder } from './payment-values';
import {
  orderPollingInterval,
  historyPollingInterval,
  hasOrderPolling,
  permitOrderRead,
  guardOrderRead,
} from './order-polling';

export type PaymentOrderInitial = ConsoleQueryInitial<PaymentOrder>;
export type TopupOrdersInitial = ConsoleQueryInitial<StripeOrderPage>;
export function paymentOrderQueryKey(owner: QueryOwner, id: string) {
  return [
    'account',
    owner.issuer ?? null,
    owner.id,
    'billing',
    'nowpayments',
    'orders',
    id,
  ] as const;
}
function topupOrdersFamilyKey(owner: QueryOwner) {
  return ['account', owner.issuer ?? null, owner.id, 'billing', 'orders'] as const;
}
export function topupOrdersQueryKey(owner: QueryOwner, input: StripeOrderQuery) {
  return [...topupOrdersFamilyKey(owner), input] as const;
}
export async function invalidateTopupOrders(
  scope: ReturnType<typeof useAccountQueryScope>,
  id?: string,
) {
  const current = scope.capture();
  if (!scope.enabled || !scope.owner || !current()) return;
  const queries = scope.client.getQueryCache().findAll({
    queryKey: accountQueryKey(scope.epoch, topupOrdersFamilyKey(scope.owner)),
  });
  if (id) {
    const detail = scope.client.getQueryCache().find({
      queryKey: accountQueryKey(scope.epoch, paymentOrderQueryKey(scope.owner, id)),
      exact: true,
    });
    if (detail) queries.push(detail);
  }
  const filter = { predicate: (query: (typeof queries)[number]) => queries.includes(query) };
  await scope.client.cancelQueries(filter);
  if (!current()) return;
  for (const query of queries) {
    if (query.isActive()) permitOrderRead(query);
  }
  await scope.client.invalidateQueries({ ...filter, refetchType: 'active' });
}
export function usePaymentOrderQuery(id: string, initial?: PaymentOrderInitial) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  const queryKey = owner
    ? paymentOrderQueryKey(owner, id)
    : ['account-unconfirmed', 'billing', 'order', id];
  const query = useConsoleQuery({
    queryKey,
    initial,
    staleTime: 0,
    gcTime: queryGcTime(300000),
    refetchOnMount: false,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    refetchInterval: (resource) => orderPollingInterval(resource, pendingPayment),
    refetchIntervalInBackground: false,
    queryFn: ({ signal, client, queryKey: key }) => {
      if (!owner || !isUuid(id)) throw new QueryReadError({ kind: 'validation' });
      guardOrderRead(client.getQueryCache().find({ queryKey: key, exact: true }));
      return readQueryResult(`/api/console/billing/nowpayments/orders/${id}`, {
        signal,
        retry: false,
        parse: (value) => parsePaymentOrderDto(value, owner, id),
        init: { headers: billingOwnerHeaders(owner) },
      });
    },
  });
  const resource = scope.client
    .getQueryCache()
    .find({ queryKey: accountQueryKey(scope.epoch, queryKey), exact: true });
  return {
    ...query,
    refresh: () => {
      permitOrderRead(resource);
      return query.refresh();
    },
    automatic:
      hasOrderPolling(resource) && !query.isPaused && !!query.data && isPendingOrder(query.data),
  };
}
export function useTopupOrdersQuery(
  input: StripeOrderQuery,
  initial?: TopupOrdersInitial,
  reviewPendingAttempt = false,
) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  const first = initial?.result.ok ? initial.result.data : { page: 1, size: 20 };
  const query = useConsoleQuery({
    queryKey: owner
      ? topupOrdersQueryKey(owner, input)
      : ['account-unconfirmed', 'billing', 'orders', input],
    initial: sameOrderInput(input, first) ? initial : undefined,
    staleTime: 0,
    gcTime: queryGcTime(300000),
    placeholderData: keepPreviousData,
    refetchOnMount: (resource) => {
      if (reviewPendingAttempt) {
        permitOrderRead(resource);
        return 'always';
      }
      return resource.state.data === undefined && resource.state.error === null;
    },
    refetchOnWindowFocus: (resource) => {
      permitOrderRead(resource);
      return 'always';
    },
    refetchOnReconnect: false,
    refetchInterval: (resource) =>
      historyPollingInterval(
        {
          client: scope.client,
          epoch: scope.epoch,
          familyKey: accountQueryKey(
            scope.epoch,
            owner ? topupOrdersFamilyKey(owner) : ['account-unconfirmed', 'billing', 'orders'],
          ),
        },
        resource,
        pendingHistory,
      ),
    refetchIntervalInBackground: false,
    queryFn: ({ signal, client, queryKey: key }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      guardOrderRead(client.getQueryCache().find({ queryKey: key, exact: true }));
      return readTopupOrdersQuery(owner, input, signal);
    },
  });
  return useHistoryFallback(input, query, owner);
}
function useHistoryFallback(
  input: StripeOrderQuery,
  query: ReturnType<typeof useConsoleQuery<StripeOrderPage>>,
  owner: QueryOwner | undefined,
) {
  const scope = useAccountQueryScope();
  const [previous, setPrevious] = useState({ client: scope.client, epoch: scope.epoch, input });
  const queryKey = owner
    ? topupOrdersQueryKey(owner, input)
    : ['account-unconfirmed', 'billing', 'orders', input];
  if (
    previous.client !== scope.client ||
    previous.epoch !== scope.epoch ||
    (query.data && !query.isPlaceholderData && !sameOrderInput(previous.input, input))
  ) {
    setPrevious({ client: scope.client, epoch: scope.epoch, input });
  }
  const permitted = previous.client === scope.client && previous.epoch === scope.epoch;
  const fallback = useConsoleQuery<StripeOrderPage>({
    queryKey: owner ? topupOrdersQueryKey(owner, permitted ? previous.input : input) : queryKey,
    enabled: false,
    staleTime: 0,
    gcTime: queryGcTime(300000),
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      return readTopupOrdersQuery(owner, permitted ? previous.input : input, signal);
    },
  });
  const resource = scope.client
    .getQueryCache()
    .find({ queryKey: accountQueryKey(scope.epoch, queryKey), exact: true });
  return {
    ...query,
    refresh: () => {
      permitOrderRead(resource);
      return query.refresh();
    },
    data:
      query.data ?? (permitted && query.error && resource?.isActive() ? fallback.data : undefined),
  };
}
function pendingPayment(value: unknown) {
  return isRecord(value) && isOrderState(value.state) && isPendingOrder({ state: value.state });
}
function pendingHistory(value: unknown) {
  return (
    isRecord(value) &&
    Array.isArray(value.items) &&
    value.items.some((item: unknown) => isRecord(item) && item.status === 'pending')
  );
}

function sameOrderInput(left: StripeOrderQuery, right: StripeOrderQuery) {
  return left.page === right.page && left.size === right.size && left.keyword === right.keyword;
}
export function readTopupOrdersQuery(
  owner: QueryOwner,
  input: StripeOrderQuery,
  signal: AbortSignal,
) {
  if (!isSafeIntegerInRange(input.page, 1, 1000000) || !isSafeIntegerInRange(input.size, 1, 100))
    throw new QueryReadError({ kind: 'validation' });
  const parameters = new URLSearchParams({ page: String(input.page), size: String(input.size) });
  if (input.keyword !== undefined) parameters.set('keyword', input.keyword);
  return readQueryResult(`/api/console/billing/orders?${parameters}`, {
    signal,
    retry: false,
    parse: (value) => parseOrderPageDto(value, owner, input),
    init: { headers: billingOwnerHeaders(owner) },
  });
}
