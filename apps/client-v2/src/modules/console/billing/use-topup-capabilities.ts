'use client';

import { useMemo } from 'react';
import {
  usePaymentCapabilities,
  useStripeCapabilities,
  capabilityResult,
  type PaymentCapabilitiesInitial,
  type StripeCapabilitiesInitial,
} from './capability-query';
import type { PayCurrency } from './payment-contract';
import { isPayableAmount } from './payment-values';
import { useTopupPreview, useWeChatPreview } from './use-topup-preview';

export function useTopupCapabilities(props: {
  capabilities: PaymentCapabilitiesInitial;
  stripeCapabilities: StripeCapabilitiesInitial;
}) {
  const nowQuery = usePaymentCapabilities(props.capabilities);
  const stripeQuery = useStripeCapabilities(props.stripeCapabilities);
  const nowCapabilities = useMemo(
    () => capabilityResult(nowQuery.data, nowQuery.error),
    [nowQuery.data, nowQuery.error],
  );
  const stripeCapabilities = useMemo(
    () => capabilityResult(stripeQuery.data, stripeQuery.error),
    [stripeQuery.data, stripeQuery.error],
  );
  const nowVersion = useCapabilityVersion(nowQuery, props.capabilities.result);
  const stripeVersion = useCapabilityVersion(stripeQuery, props.stripeCapabilities.result);
  const capabilitySource = useMemo(
    () => ({ stripe: stripeVersion, nowpayments: nowVersion }),
    [nowVersion, stripeVersion],
  );
  return {
    pending: capabilityReading(nowQuery) || capabilityReading(stripeQuery),
    nowQuery,
    stripeQuery,
    nowCapabilities,
    stripeCapabilities,
    nowVersion,
    stripeVersion,
    capabilitySource,
  };
}

export function useTopupQuote(
  amount: { cents: string | null; currency: PayCurrency; raw: string; mode: 'preset' | 'custom' },
  {
    nowQuery,
    stripeQuery,
    stripeCapabilities,
    nowCapabilities,
    capabilitySource,
    creating,
  }: Pick<
    ReturnType<typeof useTopupCapabilities>,
    'nowQuery' | 'stripeQuery' | 'stripeCapabilities' | 'nowCapabilities' | 'capabilitySource'
  > & { creating: boolean },
) {
  const input = {
    amountUsdCents: amount.cents,
    rawAmount: amount.raw,
    amountMode: amount.mode,
    payCurrency: amount.currency,
    paymentOptions: nowCapabilities.ok ? nowCapabilities.data.paymentOptions : undefined,
    stripeEnabled:
      stripeCapabilities.ok &&
      stripeCapabilities.data.enabled &&
      !stripeQuery.error &&
      !stripeQuery.isFetching,
    nowEnabled:
      nowCapabilities.ok &&
      nowCapabilities.data.enabled &&
      isPayableAmount(amount.cents, nowCapabilities.data) &&
      !nowQuery.error &&
      !nowQuery.isFetching,
    source: capabilitySource,
    paused: creating,
  };
  const preview = useTopupPreview(input);
  const wechat = useWeChatPreview(input);
  return { ...preview, wechat };
}

function useCapabilityVersion(
  query: { data: unknown; revision: string; isFetching: boolean },
  initial: unknown,
) {
  return useMemo(
    () => ({ data: query.data, revision: query.revision, fetching: query.isFetching, initial }),
    [query.data, query.revision, query.isFetching, initial],
  );
}

function capabilityReading(query: {
  isPending: boolean;
  isFetching: boolean;
  fetchStatus: string;
}) {
  return query.fetchStatus !== 'paused' && (query.isPending || query.isFetching);
}
