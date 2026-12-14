'use client';

import {
  accountQueryKey,
  queryGcTime,
  QueryReadError,
  useAccountQueryScope,
} from '../../../lib/query';
import { isRecord } from '../../../lib/validation';
import { useConsoleQuery } from '../account/query';
import { guardOrderRead, orderPollingInterval, permitOrderRead } from './order-polling';
import { readTopupOrdersQuery } from './order-query';
import type { StripeOrder } from './stripe-contract';
import { isStripeOrderPayment, isStripeTradeNo } from './stripe-values';

export function useStripeReturnQuery(tradeNo: string) {
  const scope = useAccountQueryScope();
  const { owner } = scope;
  const key = ['account', owner?.issuer ?? null, owner?.id, 'billing', 'stripe-return', tradeNo];
  const query = useConsoleQuery<StripeOrder | null>({
    queryKey: key,
    staleTime: 0,
    gcTime: queryGcTime(300000),
    refetchOnMount: false,
    refetchOnWindowFocus: (resource) => {
      const result = resource.state.data;
      if (result && (!('data' in result) || !awaitingStripeCredit(result.data))) return false;
      permitOrderRead(resource);
      return 'always';
    },
    refetchOnReconnect: false,
    refetchIntervalInBackground: false,
    refetchInterval: (resource) => orderPollingInterval(resource, awaitingStripeCredit),
    queryFn: async ({ signal, client, queryKey }) => {
      if (!owner || !isStripeTradeNo(tradeNo)) throw new QueryReadError({ kind: 'validation' });
      guardOrderRead(client.getQueryCache().find({ queryKey, exact: true }));
      const size = 20;
      for (let page = 1; ; page++) {
        const result = await readTopupOrdersQuery(owner, { page, size, keyword: tradeNo }, signal);
        const exact = result.items.find(
          (order) =>
            order.tradeNo === tradeNo &&
            isStripeOrderPayment(order.paymentProvider, order.paymentMethod),
        );
        if (exact || page * size >= result.total) return exact ?? null;
      }
    },
  });
  return {
    ...query,
    refresh: () => {
      permitOrderRead(
        scope.client
          .getQueryCache()
          .find({ queryKey: accountQueryKey(scope.epoch, key), exact: true }),
      );
      return query.refresh();
    },
  };
}

function awaitingStripeCredit(order: unknown) {
  return order === null || (isRecord(order) && order.status === 'pending');
}
