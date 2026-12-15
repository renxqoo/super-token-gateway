'use client';

import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from 'react';
import { createStore, useStore, type StoreApi } from 'zustand';
import type { QueryClient } from '@tanstack/react-query';
import { callAuthAction, type AuthError, type AuthResult } from '../../auth';
import { useConsoleErrorRecovery } from '../account';
import type { StripeActions, StripeCapabilities, StripeCheckout } from './stripe-contract';
import type { StripePreview } from './topup-preview-contract';
import { notifyStripeAttemptResult } from './stripe-attempt-events';
import {
  beginStripeAttempt,
  recordStripeOrder,
  clearStripePendingAttempt,
  readStripePendingAttempt,
} from './stripe-attempt-storage';
import { trustedStripeCheckoutUrl } from './stripe-values';
import { isPaymentIdentityError } from './payment-error';
import { useAccountQueryScope } from '../../../lib/query';
import { invalidateTopupOrders } from './order-query';

interface Input {
  capabilities: AuthResult<StripeCapabilities>;
  capabilityRevision: object;
  capabilitiesPending: boolean;
  capabilityError: AuthError | null;
  refreshCapabilities: () => void;
  actions: Pick<StripeActions, 'create'>;
  scope: string;
  preview: AuthResult<StripePreview> | null;
  previewPaused: boolean;
  refresh: () => void;
  amountUsdCents: string | null;
}
interface Control {
  active: boolean;
  identityRevision: number;
}
interface QuoteReview {
  checkout: StripeCheckout;
  original: StripePreview;
  currentScope: () => boolean;
  scope: string;
  attemptId: string;
  revision: number;
}
interface WeChatPayment {
  quote: StripePreview;
  onPreviewChanged: () => void;
}
interface Context extends Input {
  state: ReturnType<typeof initialState>;
  setState: Dispatch<SetStateAction<ReturnType<typeof initialState>>>;
  control: RefObject<Control>;
  accountScope: ReturnType<typeof useAccountQueryScope>;
  creation: StoreApi<number | null>;
  currentScope: () => boolean;
}
const creations = new WeakMap<QueryClient, StoreApi<number | null>>();
function stripeCreation(client: QueryClient) {
  let store = creations.get(client);
  if (!store) {
    store = createStore<number | null>(() => null);
    creations.set(client, store);
  }
  return store;
}
export function useStripeTopup(input: Input) {
  const accountScope = useAccountQueryScope();
  const creation = stripeCreation(accountScope.client);
  const creating = useStore(creation) === accountScope.epoch;
  const { capabilities, capabilityError } = input;
  const [state, setState] = useState(initialState);
  const control = useStripeLifecycle(capabilities);
  useConsoleErrorRecovery(
    state.error ?? capabilityError ?? (capabilities.ok ? null : capabilities.error),
  );
  const error =
    isPaymentIdentityError(state.error) && state.errorRevision !== input.capabilityRevision
      ? null
      : state.error;
  const available: AuthResult<StripeCapabilities> =
    error && isPaymentIdentityError(error) ? { ok: false, error } : capabilities;
  const context = {
    ...input,
    capabilities: available,
    state,
    setState,
    control,
    accountScope,
    creation,
    currentScope: accountScope.capture(),
  };
  return {
    ...state,
    creating,
    ...quoteReviewControls(context),
    error,
    capabilities: available,
    capabilityError,
    refreshCapabilities: input.refreshCapabilities,
    wechatAmount: canReadCheckout(context) ? context.amountUsdCents : null,
    capabilitiesPending: input.capabilitiesPending,
    canSubmit: !creating && currentQuote(context) !== null,
    pay: (checkoutAvailable: () => boolean, wechat?: WeChatPayment) =>
      pay(context, checkoutAvailable, wechat),
    invalidate: () =>
      setState((prior) => ({ ...prior, error: null, submittedPreview: null, review: null })),
  };
}
function quoteReviewControls(context: Context) {
  const { capabilities, capabilityError, state, control, setState } = context;
  const review =
    state.review?.currentScope() &&
    state.review.scope === context.scope &&
    capabilities.ok &&
    capabilities.data.enabled &&
    !capabilityError &&
    state.review.original.amountUsdCents === context.amountUsdCents &&
    state.review.revision === control.current.identityRevision
      ? state.review
      : null;
  function dismissReview() {
    setState((prior) => ({ ...prior, review: null }));
  }
  function confirmReview(available: () => boolean) {
    if (
      !review ||
      !control.current.active ||
      !available() ||
      !review.currentScope() ||
      review.revision !== control.current.identityRevision
    )
      return null;
    if (
      !recordStripeOrder(review.scope, review.attemptId, {
        tradeNo: review.checkout.tradeNo,
        quote: review.checkout.preview,
      })
    ) {
      setState((prior) => ({ ...prior, saved: false }));
      return null;
    }
    setState((prior) => ({ ...prior, saved: true, review: null }));
    return review.checkout.checkoutUrl;
  }
  return { review, dismissReview, confirmReview };
}
function useStripeLifecycle(capabilities: AuthResult<StripeCapabilities>) {
  const control = useRef<Control>({
    active: false,
    identityRevision: 0,
  });
  useLayoutEffect(() => {
    if (capabilities.ok ? !capabilities.data.enabled : isPaymentIdentityError(capabilities.error))
      control.current.identityRevision++;
  }, [capabilities]);
  useEffect(() => {
    const { current } = control;
    current.active = true;
    return () => {
      current.active = false;
    };
  }, []);
  return control;
}
function initialState() {
  return {
    errorRevision: null as object | null,
    saved: true,
    review: null as QuoteReview | null,
    submittedPreview: null as StripePreview | null,
    errorOrigin: null as 'create' | null,
    error: null as AuthError | null,
  };
}
function canReadCheckout({ capabilities, capabilityError, amountUsdCents }: Input) {
  return (
    capabilities.ok &&
    capabilities.data.enabled &&
    !capabilityError &&
    amountUsdCents !== null &&
    /^[1-9]\d*$/.test(amountUsdCents)
  );
}

function currentQuote(input: Input, wechat?: WeChatPayment) {
  if (!canReadCheckout(input) || input.capabilitiesPending) return null;
  const { preview, previewPaused, amountUsdCents } = input;
  const quote = wechat?.quote ?? (preview?.ok ? preview.data : null);
  if (
    !quote ||
    quote.amountUsdCents !== amountUsdCents ||
    (wechat ? !quote.checkoutRequest.expected_checkout_amount_minor : previewPaused)
  )
    return null;
  return quote;
}

async function pay(context: Context, available: () => boolean, wechat?: WeChatPayment) {
  const { control, setState, creation, accountScope } = context;
  const quote = currentQuote(context, wechat);
  if (
    !quote ||
    !control.current.active ||
    creation.getState() === accountScope.epoch ||
    !context.currentScope() ||
    !available()
  )
    return null;
  creation.setState(accountScope.epoch);
  setState((prior) => ({ ...prior, error: null, review: null }));
  try {
    return await createCheckout(context, quote, wechat?.onPreviewChanged);
  } finally {
    if (creation.getState() === accountScope.epoch) creation.setState(null);
  }
}
async function createCheckout(
  context: Context,
  quote: StripePreview,
  onPreviewChanged?: () => void,
) {
  const { control, scope, actions, setState } = context;
  const revision = control.current.identityRevision;
  const attemptId = beginStripeAttempt(scope);
  if (!attemptId) {
    setState((prior) => ({ ...prior, saved: false }));
    return null;
  }
  setState((prior) => ({
    ...prior,
    saved: true,
    submittedPreview: quote,
    error: null,
  }));
  const result = await callAuthAction(() => actions.create(quote.checkoutRequest));
  const current = context.currentScope();
  if (result.ok && current) void invalidateTopupOrders(context.accountScope);
  if (!current || revision !== control.current.identityRevision) return null;
  if (result.ok && trustedStripeCheckoutUrl(result.data.checkoutUrl)) {
    return acceptStripeReceipt(context, {
      checkout: result.data,
      original: quote,
      currentScope: context.currentScope,
      scope,
      attemptId,
      revision,
    });
  }
  const error: AuthError = result.ok ? { kind: 'invalid-response' } : result.error;
  recoverCreateError(scope, attemptId, error);
  if (!control.current.active) return null;
  if (error.upstreamCode === 'preview_changed') {
    (onPreviewChanged ?? context.refresh)();
    return null;
  }
  setState((prior) => ({
    ...prior,
    error,
    errorOrigin: 'create',
    errorRevision: context.capabilityRevision,
  }));
  return null;
}

function recoverCreateError(scope: string, attemptId: string, error: AuthError) {
  if (
    ['network', 'timeout', 'invalid-response', 'aborted'].includes(error.kind) ||
    (error.httpStatus ?? 0) >= 500
  ) {
    if (readStripePendingAttempt(scope) === attemptId) notifyStripeAttemptResult(scope);
  } else {
    clearStripePendingAttempt(scope, attemptId);
  }
}

function acceptStripeReceipt({ control, setState }: Context, receipt: QuoteReview) {
  const { checkout, original, scope, attemptId } = receipt;
  const changed =
    checkout.preview.payUsdCents !== original.payUsdCents ||
    checkout.preview.expectedCredits !== original.expectedCredits;
  const saved = recordStripeOrder(scope, attemptId, {
    tradeNo: checkout.tradeNo,
    quote: changed ? undefined : checkout.preview,
  });
  if (!control.current.active) return null;
  const review = changed || !saved ? receipt : null;
  setState((prior) => ({ ...prior, saved, review }));
  return review ? null : checkout.checkoutUrl;
}
