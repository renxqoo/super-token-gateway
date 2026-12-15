'use client';

import { useMemo, useReducer, useState } from 'react';
import { useAccountQueryScope } from '../../../lib/query';
import type { AuthError, AuthResult } from '../../auth';
import type { PayCurrency, PaymentOption } from './payment-contract';
import type { StripePreview, NowPreview } from './topup-preview-contract';
import type { PaymentPreviewLimits } from '../../../lib/payment-preview-limits';
import { getTopupAmountError } from './topup-amount-validation';
import { useProviderPreview } from './preview-query';
import { usePreviewControls } from './use-preview-controls';
import { previewPreparations, useInactivePreview, usePreviewAmount } from './use-preview-input';

interface Input {
  amountUsdCents: string | null;
  rawAmount: string;
  amountMode: 'preset' | 'custom';
  payCurrency: PayCurrency;
  paymentOptions?: PaymentOption[];
  stripeEnabled: boolean;
  nowEnabled: boolean;
  source: { stripe: unknown; nowpayments: unknown };
  paused: boolean;
}
export function useTopupPreview(input: Input) {
  const scope = useAccountQueryScope();
  const enabled = validAmount(input.amountUsdCents) && !input.paused && scope.enabled;
  const stripeActive = enabled && input.stripeEnabled;
  const stripeReady = usePreviewReadiness(input, stripeActive, 'stripe');
  const nowReady = usePreviewReadiness(input, enabled && input.nowEnabled, 'nowpayments');
  const request = { amountUsdCents: input.amountUsdCents ?? '', payCurrency: input.payCurrency };
  const stripeEnabled = stripeReady.ready;
  const nowEnabled = nowReady.ready;
  const stripe = useProviderPreview('stripe', request, {
    enabled: stripeEnabled,
    generation: stripeReady.generation,
  });
  const now = useProviderPreview('nowpayments', request, {
    enabled: nowEnabled,
    generation: nowReady.generation,
  });
  const controls = usePreviewControls(input, [stripe, now]);
  useInactivePreview(stripe.key, stripeEnabled, controls.preparations);
  useInactivePreview(now.key, nowEnabled, controls.preparations);
  const stripeResult = previewResult(stripe, stripeEnabled, 'stripe');
  const stripeLimits = useStripeAmountLimits(stripeReady.boundary, stripeResult);
  const stripeAmountError =
    stripeActive && stripeLimits ? getTopupAmountError(input.amountUsdCents, stripeLimits) : null;
  return {
    stripe: stripeResult,
    stripeAmountError,
    nowpayments: previewResult(now, nowEnabled, 'nowpayments'),
    stripeFetching: stripeEnabled && stripe.isFetching,
    nowFetching: nowEnabled && now.isFetching,
    stripePaused: isPaused(stripeEnabled, stripe),
    nowPaused: isPaused(nowEnabled, now),
    pending: enabled && (stripe.isFetching || now.isFetching),
    refresh: () =>
      controls.refresh(enabled, [
        ...(input.stripeEnabled ? [stripe] : []),
        ...(input.nowEnabled ? [now] : []),
      ]),
    prepare: controls.prepare,
  };
}

export function useWeChatPreview(input: Input) {
  const scope = useAccountQueryScope();
  const active =
    scope.enabled && input.stripeEnabled && !input.paused && validAmount(input.amountUsdCents);
  const { ready, generation } = usePreviewReadiness(input, active, 'stripe');
  const [revision, requote] = useReducer((value: number) => value + 1, 0);
  const query = useProviderPreview(
    'stripe',
    {
      amountUsdCents: input.amountUsdCents ?? '',
      payCurrency: input.payCurrency,
      wechat: true,
    },
    { enabled: ready, generation: `${generation}:${revision}` },
  );
  useInactivePreview(query.key, ready, previewPreparations(scope.client));
  const paused = isPaused(ready, query);
  return {
    result: previewResult(query, ready && !query.isFetching && !paused, 'stripe'),
    paused,
    requote,
  };
}
interface PreviewQuery {
  data: StripePreview | NowPreview | undefined;
  error: AuthError | null;
}
function previewResult(
  query: PreviewQuery,
  visible: boolean,
  provider: 'stripe',
): AuthResult<StripePreview> | null;
function previewResult(
  query: PreviewQuery,
  visible: boolean,
  provider: 'nowpayments',
): AuthResult<NowPreview> | null;
function previewResult(
  query: PreviewQuery,
  visible: boolean,
  provider: 'stripe' | 'nowpayments',
): AuthResult<StripePreview | NowPreview> | null {
  if (!visible) return null;
  if (query.error) return { ok: false, error: query.error };
  return query.data?.provider === provider ? { ok: true, data: query.data } : null;
}

function validAmount(amount: string | null) {
  return amount !== null && /^[1-9]\d*$/.test(amount);
}
function isPaused(enabled: boolean, query: { fetchStatus: string }) {
  return enabled && query.fetchStatus === 'paused';
}

function usePreviewReadiness(input: Input, enabled: boolean, provider: 'stripe' | 'nowpayments') {
  const { amountUsdCents: amount, rawAmount: raw, amountMode: mode } = input;
  const source = input.source[provider];
  const currency = provider === 'nowpayments' ? input.payCurrency : undefined;
  const scope = useAccountQueryScope();
  const boundary = useMemo(
    () => ({
      epoch: scope.epoch,
      id: scope.owner?.id,
      issuer: scope.owner?.issuer,
      source,
      currency,
    }),
    [scope.epoch, scope.owner?.id, scope.owner?.issuer, source, currency],
  );
  const readiness = usePreviewAmount({ value: amount, raw, boundary, mode, active: enabled });
  return { ready: enabled && readiness.ready, generation: readiness.generation, boundary };
}

function useStripeAmountLimits(boundary: object, result: AuthResult<StripePreview> | null) {
  const [saved, setSaved] = useState({ boundary, limits: null as PaymentPreviewLimits | null });
  if (saved.boundary !== boundary) {
    setSaved({ boundary, limits: null });
    return null;
  }
  let { limits } = saved;
  if (result?.ok === false && result.error.previewAmountLimits?.provider === 'stripe')
    limits = result.error.previewAmountLimits;
  if (result?.ok && getTopupAmountError(result.data.amountUsdCents, limits)) limits = null;
  if (saved.limits !== limits) setSaved({ boundary, limits });
  return limits;
}
