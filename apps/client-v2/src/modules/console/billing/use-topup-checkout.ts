'use client';

import { useRef, useState } from 'react';
import { useLocale, useTranslations } from '../../../lib/i18n';
import {
  hasExcessMoneyPrecision,
  parseMoneyCents,
  parseMoneyCentsBigInt,
} from '../../../lib/parse-money-cents';
import { isPaymentAmountRejection } from '../../../lib/payment-preview-limits';
import { useNavigationState } from '../../../lib/navigation-state';
import { formatMoneyInput, useMoneyInput } from '../../../lib/use-money-input';
import type { AuthError } from '../../auth';
import { useConsoleAccount } from '../account';
import type { PaymentCapabilitiesInitial, StripeCapabilitiesInitial } from './capability-query';
import type { PaymentActions } from './payment-contract';
import { isPaymentIdentityError } from './payment-error';
import { paymentIntentScope } from './payment-intent-storage';
import { isPayableAmount } from './payment-values';
import type { StripeActions } from './stripe-contract';
import {
  canonicalTopupAmount,
  isPresetTopupAmount,
  getTopupAmountError,
  type TopupAmountError,
} from './topup-amount-validation';
import { useCheckoutTab } from './use-checkout-tab';
import { useStripeTopup } from './use-stripe-topup';
import { useTopupCapabilities, useTopupQuote } from './use-topup-capabilities';
import { useTopupForm } from './use-topup-form';
import type { StripePreview, NowPreview } from './topup-preview-contract';

export interface PaymentTopupPanelProps {
  capabilities: PaymentCapabilitiesInitial;
  actions: Pick<PaymentActions, 'create'>;
  stripeCapabilities: StripeCapabilitiesInitial;
  stripeActions: Pick<StripeActions, 'create'>;
  scope: string;
}

function stripeLimit(cents: string | null, error: AuthError | null): TopupAmountError | null {
  if (!cents || cents === '0' || !error || !isPaymentAmountRejection(error.upstreamCode))
    return null;
  return getTopupAmountError(cents, error.previewAmountLimits ?? null) ?? { kind: 'provider' };
}

function resolveDraftAmountError({
  value,
  cents,
  inputLocale,
  touched,
  editing,
}: {
  value: string;
  cents: string | null;
  inputLocale: string;
  touched: boolean;
  editing: boolean;
}): TopupAmountError | null {
  if (!value.trim()) return null;
  let draft: TopupAmountError | null;
  if (cents === null && hasExcessMoneyPrecision(value, inputLocale)) {
    draft = { kind: 'precision' };
  } else {
    draft = getTopupAmountError(cents, null);
  }
  if (!draft) return null;
  if (draft.kind === 'precision' || (touched && !editing)) return draft;
  return null;
}

function paymentIdentityError(
  now: ReturnType<typeof useTopupForm>,
  stripe: ReturnType<typeof useStripeTopup>,
  preview: ReturnType<typeof useTopupQuote>,
) {
  const errors = [
    now.error,
    now.capabilityError,
    !now.capabilities.ok ? now.capabilities.error : null,
    stripe.error,
    stripe.capabilityError,
    !stripe.capabilities.ok ? stripe.capabilities.error : null,
    preview.stripe?.ok === false ? preview.stripe.error : null,
    preview.nowpayments?.ok === false ? preview.nowpayments.error : null,
    preview.wechat.result?.ok === false ? preview.wechat.result.error : null,
  ];
  return errors.find(isPaymentIdentityError) ?? null;
}

function useMoney(locale: string) {
  const money = useMoneyInput({
    initialValue: '',
    locale,
    parse: parseMoneyCents,
    navigationKey: 'billing.amount',
  });
  const cents =
    money.cents !== null
      ? String(money.cents)
      : (parseMoneyCentsBigInt(money.value, money.inputLocale)?.toString() ?? null);
  const [custom, setCustom] = useNavigationState(
    'billing.custom',
    false,
    (value): value is boolean => typeof value === 'boolean',
  );
  return { money, cents, custom: custom || !isPresetTopupAmount(cents), setCustom };
}

function usePreview(
  caps: ReturnType<typeof useTopupCapabilities>,
  input: { cents: string | null; raw: string; creating: boolean; custom: boolean },
) {
  const currency = caps.nowCapabilities.ok
    ? caps.nowCapabilities.data.defaultPayCurrency
    : 'usdttrc20';
  const preview = useTopupQuote(
    { cents: input.cents, currency, raw: input.raw, mode: input.custom ? 'custom' : 'preset' },
    {
      nowQuery: caps.nowQuery,
      stripeQuery: caps.stripeQuery,
      stripeCapabilities: caps.stripeCapabilities,
      nowCapabilities: caps.nowCapabilities,
      capabilitySource: caps.capabilitySource,
      creating: input.creating,
    },
  );
  return { currency, preview };
}

function useProviders({
  props,
  nowScope,
  cents,
  raw,
  custom,
  creating,
}: {
  props: PaymentTopupPanelProps;
  nowScope: string;
  cents: string | null;
  raw: string;
  custom: boolean;
  creating: boolean;
}) {
  const caps = useTopupCapabilities(props);
  const { currency, preview } = usePreview(caps, { cents, raw, creating, custom });
  const now = useTopupForm({
    capabilities: caps.nowCapabilities,
    payCurrency: currency,
    capabilityRevision: caps.nowVersion,
    capabilityError: caps.nowQuery.error,
    capabilitiesPending: caps.nowQuery.isFetching,
    refreshCapabilities: () => void caps.nowQuery.refresh(),
    actions: props.actions,
    scope: nowScope,
    amount: canonicalTopupAmount(cents),
    loadPreview: preview.prepare,
  });
  const stripe = useStripeTopup({
    capabilities: caps.stripeCapabilities,
    capabilityRevision: caps.stripeVersion,
    capabilityError: caps.stripeQuery.error,
    capabilitiesPending: caps.stripeQuery.isFetching,
    refreshCapabilities: () => void caps.stripeQuery.refresh(),
    actions: props.stripeActions,
    scope: props.scope,
    amountUsdCents: cents,
    preview: preview.stripe,
    previewPaused: preview.stripePaused,
    refresh: preview.refresh,
  });
  return { caps, preview, now, stripe };
}

function usePaymentLaunch() {
  const [creating, setCreating] = useState(false);
  const createLock = useRef(false);
  function launch(begin: () => Promise<void>, onComplete?: () => void) {
    if (createLock.current) return;
    createLock.current = true;
    setCreating(true);
    void begin().finally(() => {
      createLock.current = false;
      setCreating(false);
      onComplete?.();
    });
  }

  return { creating, createLock, launch };
}
export function useTopupCheckout(props: PaymentTopupPanelProps) {
  const locale = useLocale();
  const t = useTranslations('payments');
  const nowScope = paymentIntentScope(useConsoleAccount());
  const { money, cents, custom, setCustom } = useMoney(locale);
  const [selectedPreset, setSelectedPreset] = useState(false);
  const { creating, createLock, launch } = usePaymentLaunch();
  const providers = useProviders({
    props,
    nowScope,
    cents,
    raw: money.value,
    custom: custom || !selectedPreset,
    creating,
  });
  const stripeCheckout = useCheckoutTab(t('paying'), props.scope);
  const cryptoCheckout = useCheckoutTab(t('paying'));

  function changeAmount(next: string, isCustom = true) {
    if (createLock.current) return;
    providers.stripe.invalidate();
    providers.now.clearQuoteError();
    setSelectedPreset(!isCustom);
    setCustom(isCustom);
    money.change(isCustom ? next : formatMoneyInput(Number(next) * 100, locale));
  }

  return {
    money,
    custom,
    cents,
    creating,
    ...providers,
    stripeCheckout,
    cryptoCheckout,
    launch,
    changeAmount,
  };
}

type Checkout = ReturnType<typeof useTopupCheckout>;
export interface MethodState {
  quote: NowPreview | StripePreview | null;
  limit: TopupAmountError | null;
  loading: boolean;
  unavailable: boolean;
  disabled: boolean;
}

function checkoutAccess(s: Checkout, accountEnabled: boolean) {
  const denied = paymentIdentityError(s.now, s.stripe, s.preview);
  const identityError = !accountEnabled || !!denied;
  const previewDenial =
    denied &&
    [s.preview.stripe, s.preview.nowpayments, s.preview.wechat.result].some(
      (result) => result?.ok === false && denied === result.error,
    )
      ? denied
      : null;
  const { stripeCapabilities, nowCapabilities } = s.caps;
  const stripeEnabled =
    !identityError &&
    stripeCapabilities.ok &&
    stripeCapabilities.data.enabled &&
    !s.stripe.capabilityError;
  const stripeMethods = stripeCapabilities.ok ? stripeCapabilities.data.methods : undefined;
  const cryptoEnabled =
    !identityError && nowCapabilities.ok && nowCapabilities.data.enabled && !s.now.capabilityError;
  return { identityError, previewDenial, stripeEnabled, stripeMethods, cryptoEnabled };
}

type Channel = 'stripe' | 'wechat' | 'crypto';

function channelPreview(preview: Checkout['preview'], channel: Channel) {
  if (channel === 'wechat') return preview.wechat;
  if (channel === 'crypto') return { result: preview.nowpayments, paused: preview.nowPaused };
  return { result: preview.stripe, paused: preview.stripePaused };
}

function cryptoAcceptsAmount(s: Checkout) {
  const now = s.caps.nowCapabilities;
  return (
    now.ok &&
    isPayableAmount(s.cents, now.data) &&
    (now.data.paymentOptions.length > 1 || s.preview.nowpayments?.ok !== false)
  );
}

function canStart(s: Checkout, channel: Channel, quoted: boolean) {
  if (channel === 'crypto')
    return s.now.canSubmit && !s.cryptoCheckout.active && cryptoAcceptsAmount(s);
  if (channel === 'wechat')
    return quoted && !!s.stripe.wechatAmount && !s.stripe.capabilitiesPending && !s.stripe.creating;
  return s.stripe.canSubmit;
}

function methodState(s: Checkout, channel: Channel, enabled: boolean): MethodState {
  const { result, paused } = channelPreview(s.preview, channel);
  const error = result?.ok === false ? result.error : null;
  const limit = methodLimit(s, channel, error);
  const valid = enabled && !limit && !paused;
  const quote = valid && result?.ok && result.data.amountUsdCents === s.cents ? result.data : null;
  return {
    quote,
    limit,
    loading: valid && !result && !s.creating,
    unavailable: paused || !!error,
    disabled: !valid || s.creating || !canStart(s, channel, !!quote),
  };
}

function methodLimit(s: Checkout, channel: Channel, error: AuthError | null) {
  const { cents, preview, caps } = s;
  if (!cents || cents === '0') return null;
  if (channel === 'crypto') {
    const now = caps.nowCapabilities;
    return now.ok
      ? getTopupAmountError(cents, {
          minimum: now.data.minAmountUsdCents,
          maximum: now.data.maxAmountUsdCents,
        })
      : null;
  }
  return (channel === 'stripe' ? preview.stripeAmountError : null) ?? stripeLimit(cents, error);
}

function paymentMethods(s: Checkout, access: ReturnType<typeof checkoutAccess>) {
  const { stripeEnabled, cryptoEnabled } = access;
  const hasAmount = BigInt(s.cents ?? 0) > 0n;
  const stripeReady = stripeEnabled && hasAmount;
  const stripe = methodState(s, 'stripe', stripeReady);
  const wechat = methodState(s, 'wechat', stripeReady);
  const crypto = methodState(s, 'crypto', cryptoEnabled && hasAmount);
  const acceptsAmount =
    (stripeEnabled && (!stripe.limit || !wechat.limit)) ||
    (cryptoEnabled && cryptoAcceptsAmount(s));
  const limit = stripeEnabled ? (stripe.limit ?? wechat.limit) : crypto.limit;
  return { hasAmount, stripe, wechat, crypto, acceptsAmount, limit };
}

export function deriveCheckoutView({
  s,
  accountEnabled,
  touched,
  editing,
}: {
  s: Checkout;
  accountEnabled: boolean;
  touched: boolean;
  editing: boolean;
}) {
  const access = checkoutAccess(s, accountEnabled);
  const methods = paymentMethods(s, access);
  const draftError = resolveDraftAmountError({
    value: s.money.value,
    cents: s.cents,
    inputLocale: s.money.inputLocale,
    touched,
    editing,
  });
  const amountError = draftError ?? methods.limit;
  const invalid = !!amountError && (!!draftError || !methods.acceptsAmount);
  const { preview } = s;
  const quoteFailure = [preview.stripe, preview.nowpayments, preview.wechat.result].find(
    (result) => result?.ok === false,
  );
  const quoteError = quoteFailure?.ok === false ? quoteFailure.error : null;
  return {
    ...methods,
    ...access,
    amountError,
    invalid,
    paused: preview.stripePaused || preview.wechat.paused || preview.nowPaused,
    quoteError,
  };
}
