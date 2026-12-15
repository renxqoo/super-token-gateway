'use client';

import {
  queryGcTime,
  accountQueryKey,
  readQueryResult,
  QueryReadError,
  parseQueryFailure,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { useConsoleQuery } from '../account/query';
import {
  isPaymentAmountRejection,
  parsePaymentPreviewLimits,
} from '../../../lib/payment-preview-limits';
import { isRecord } from '../../../lib/validation';
import { parseStripeQuote } from './stripe-values';
import type { PaymentProvider } from './payment-contract';
import type { TopupPreviewInput, StripePreview, NowPreview } from './topup-preview-contract';
import { previewSchema } from './billing-read-schema';
import { billingOwnerHeaders } from './capability-query';

export function previewQueryKey(
  owner: QueryOwner,
  provider: PaymentProvider,
  input: TopupPreviewInput,
) {
  return [
    'account',
    owner.issuer ?? null,
    owner.id,
    'billing',
    'preview',
    provider,
    input.amountUsdCents,
    ...(input.wechat ? ['wechat'] : []),
    ...(provider === 'nowpayments' ? [input.payCurrency] : []),
  ] as const;
}
export function parseProviderPreview(
  value: unknown,
  provider: PaymentProvider,
  input: TopupPreviewInput,
) {
  if (
    !isRecord(value) ||
    value.amountUsdCents !== input.amountUsdCents ||
    value.payCurrency !== input.payCurrency ||
    !isRecord(value.methods)
  )
    throw new QueryReadError({ kind: 'invalid-response' });
  const result = value.methods[provider];
  if (!isRecord(result)) throw new QueryReadError({ kind: 'invalid-response' });
  if (result.ok === false) throw providerPreviewFailure(result.error, provider);
  const parsed = previewSchema.safeParse(result.data);
  if (result.ok !== true || !parsed.success) throw new QueryReadError({ kind: 'invalid-response' });
  const { data } = parsed;
  if (
    data.provider !== provider ||
    [data.amountUsdCents, data.originalPayUsdCents, data.payUsdCents].some(
      (cents) => cents !== input.amountUsdCents,
    ) ||
    data.expectedCredits === '0.0000' ||
    !validDiscountReason(data) ||
    !validProviderQuote(data, input)
  )
    throw new QueryReadError({ kind: 'invalid-response' });
  return data;
}
function providerPreviewFailure(value: unknown, provider: PaymentProvider) {
  const failure = parseQueryFailure(value);
  if (!failure) return new QueryReadError({ kind: 'invalid-response' });
  if (
    failure.httpStatus === 400 &&
    isPaymentAmountRejection(failure.upstreamCode) &&
    isRecord(value)
  ) {
    failure.previewAmountLimits = parsePaymentPreviewLimits(value.previewAmountLimits, provider);
  }
  return new QueryReadError(failure);
}

export function useProviderPreview(
  provider: PaymentProvider,
  input: TopupPreviewInput,
  { enabled, generation }: { enabled: boolean; generation: number | string },
) {
  const scope = useAccountQueryScope();
  const { owner } = scope;
  const key = owner
    ? [...previewQueryKey(owner, provider, input), generation]
    : ['account-unconfirmed', 'billing', 'preview', provider, generation];
  const query = useConsoleQuery({
    queryKey: key,
    enabled,
    staleTime: 0,
    gcTime: queryGcTime(0),
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    queryFn: async ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      try {
        return await readProviderPreview(owner, input, { provider, signal });
      } catch (error) {
        if (
          provider !== 'stripe' ||
          !(error instanceof QueryReadError) ||
          error.upstreamCode !== 'preview_changed' ||
          signal.aborted
        )
          throw error;
        return readProviderPreview(owner, input, { provider, signal });
      }
    },
  });
  return { ...query, provider, key: accountQueryKey(scope.epoch, key) };
}
export function readProviderPreview(
  owner: QueryOwner,
  input: TopupPreviewInput,
  { provider, signal }: { provider: PaymentProvider; signal: AbortSignal },
) {
  const request = { ...input, providers: [provider] };
  return readQueryResult('/api/console/billing/preview', {
    signal,
    retry: false,
    parse: (value) => parseProviderPreview(value, provider, input),
    init: {
      method: 'POST',
      headers: { ...billingOwnerHeaders(owner), 'Content-Type': 'application/json' },
      body: JSON.stringify(request),
    },
  });
}

function validProviderQuote(data: StripePreview | NowPreview, input: TopupPreviewInput) {
  if (data.provider === 'stripe')
    return (
      (data.checkoutRequest.expected_checkout_amount_minor !== undefined) === !!input.wechat &&
      parseStripeQuote(data.payUsdCents, data.expectedCredits) !== null
    );
  return (
    data.checkoutRequest.amount_usd_cents === input.amountUsdCents &&
    data.checkoutRequest.pay_currency === input.payCurrency &&
    data.checkoutRequest.fee_mode === data.feeMode &&
    data.creditBasis === (data.feeMode === 'deduct' ? 'net_settlement' : 'purchased_quota')
  );
}

function validDiscountReason(data: StripePreview | NowPreview) {
  return (
    data.discountReason === (data.promotionCodesEnabled ? 'checkout_promotion_only' : 'no_discount')
  );
}
