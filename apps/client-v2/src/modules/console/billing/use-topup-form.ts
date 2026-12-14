'use client';

import {
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type Dispatch,
  type SetStateAction,
  type RefObject,
} from 'react';
import { callAuthAction, type AuthError, type AuthResult } from '../../auth';
import { useConsoleErrorRecovery } from '../account';
import { useAccountQueryScope } from '../../../lib/query';
import type {
  PaymentActions,
  PaymentCapabilities,
  PaymentIntent,
  PaymentOrder,
  PayCurrency,
} from './payment-contract';
import {
  hasLegacyPaymentIntent,
  readPaymentIntent,
  savePaymentIntent,
} from './payment-intent-storage';
import { isPayableAmount, usdInputToCents } from './payment-values';
import { isPaymentIdentityError } from './payment-error';
import type { LoadTopupPreview, NowPreview } from './topup-preview-contract';
import { invalidateTopupOrders } from './order-query';

interface TopupState {
  errorRevision: object | null;
  quoteError: { currency: PayCurrency; amount: string; revision: object; error: AuthError } | null;
  intent: PaymentIntent | null;
  order: PaymentOrder | null;
  pending: boolean;
  error: AuthError | null;
  invalid: boolean;
  saved: boolean;
  legacyIntent: boolean;
}
interface TopupContext extends TopupInput {
  state: TopupState & {
    amount: string;
    payCurrency: PayCurrency;
    capabilities: AuthResult<PaymentCapabilities>;
    capabilityError: AuthError | null;
    capabilitiesPending: boolean;
  };
  setState: Dispatch<SetStateAction<TopupState>>;
  active: RefObject<boolean>;
  lock: RefObject<boolean>;
  identityRevision: RefObject<number>;
  current: () => boolean;
  accountScope: ReturnType<typeof useAccountQueryScope>;
  currentScope: () => boolean;
}

interface TopupInput {
  payCurrency: PayCurrency;
  capabilitiesPending: boolean;
  capabilities: AuthResult<PaymentCapabilities>;
  capabilityError: AuthError | null;
  refreshCapabilities: () => void;
  capabilityRevision: object;
  actions: Pick<PaymentActions, 'create'>;
  scope: string;
  amount: string;
  loadPreview: LoadTopupPreview;
}

export function useTopupForm(input: TopupInput) {
  const accountScope = useAccountQueryScope();
  const { capabilities, capabilityRevision, capabilityError, scope, amount } = input;
  const [state, setState] = useState(() => initialState(scope));
  const lifecycle = useTopupLifecycle(capabilities);
  const error =
    isPaymentIdentityError(state.error) && state.errorRevision !== capabilityRevision
      ? null
      : state.error;
  const available: AuthResult<PaymentCapabilities> =
    error && isPaymentIdentityError(error) ? { ok: false, error } : capabilities;
  useConsoleErrorRecovery(
    error ?? capabilityError ?? (capabilities.ok ? null : capabilities.error),
  );
  const current = {
    ...state,
    error,
    amount,
    capabilities: available,
    capabilityError,
    capabilitiesPending: input.capabilitiesPending,
    payCurrency: input.payCurrency,
  };
  const currentPreparation = useCurrentPreparation(input);
  const context = {
    state: current,
    setState,
    ...lifecycle,
    ...input,
    current: currentPreparation,
    accountScope,
    currentScope: accountScope.capture(),
  };
  return formControls(context);
}
function formControls(context: TopupContext) {
  const { state: current, setState, capabilityRevision, refreshCapabilities } = context;
  return {
    ...current,
    quoteError: matchingQuoteError(current.quoteError, current.amount, capabilityRevision),
    refreshCapabilities,
    canSubmit:
      canStart(current) &&
      !isUnresolved(current) &&
      current.capabilities.ok &&
      isPayableAmount(usdInputToCents(current.amount), current.capabilities.data),
    canResume: canStart(current) && isUnresolved(current),
    resume: (available: () => boolean) =>
      submit(context, { action: 'resume', preview: null }, available),
    submit: (
      payCurrency: PayCurrency,
      preview: AuthResult<NowPreview> | null,
      checkoutAvailable: () => boolean,
    ) =>
      submit(
        { ...context, state: { ...current, payCurrency } },
        { action: 'new', preview },
        checkoutAvailable,
      ),
    clearQuoteError: () => {
      if (current.quoteError) setState((previous) => ({ ...previous, quoteError: null }));
    },
    discardLegacy: () => discardLegacy(context),
  };
}

function matchingQuoteError(failure: TopupState['quoteError'], amount: string, revision: object) {
  return failure?.amount === amount && failure.revision === revision ? failure : null;
}

function useCurrentPreparation(input: TopupInput) {
  const accountScope = useAccountQueryScope();
  const { scope, amount, capabilities, capabilityRevision, capabilityError, capabilitiesPending } =
    input;
  const preparation = useMemo(
    () => ({
      scope,
      amount,
      capabilities,
      capabilityRevision,
      capabilityError,
      capabilitiesPending,
    }),
    [scope, amount, capabilities, capabilityRevision, capabilityError, capabilitiesPending],
  );
  const latest = useRef(preparation);
  useLayoutEffect(() => {
    latest.current = preparation;
  }, [preparation]);
  const currentScope = accountScope.capture();
  return () => currentScope() && latest.current === preparation;
}

function deactivate(active: RefObject<boolean>, identityRevision: RefObject<number>) {
  active.current = false;
  identityRevision.current++;
}

function discardLegacy({ scope, setState }: TopupContext) {
  const saved = savePaymentIntent(scope, null);
  setState((previous) => ({ ...previous, saved, ...(saved ? { legacyIntent: false } : {}) }));
}

function isUnresolved(state: TopupState) {
  return !!state.intent && !state.intent.orderId;
}

function initialState(scope: string): TopupState {
  const stored = readPaymentIntent(scope);
  const intent = stored?.orderId ? null : stored;
  return {
    intent,
    errorRevision: null,
    quoteError: null,
    order: null,
    pending: false,
    error: null,
    invalid: false,
    saved: true,
    legacyIntent: hasLegacyPaymentIntent(scope),
  };
}

function canStart(state: TopupContext['state']) {
  return (
    !state.legacyIntent &&
    state.capabilities.ok &&
    state.capabilities.data.enabled &&
    !state.capabilityError &&
    !state.capabilitiesPending &&
    !state.pending
  );
}

function isPreparationCurrent(context: TopupContext, revision: number) {
  return (
    context.active.current && revision === context.identityRevision.current && context.current()
  );
}
async function submit(
  context: TopupContext,
  { preview, action }: { preview: AuthResult<NowPreview> | null; action: 'new' | 'resume' },
  available: () => boolean,
): Promise<PaymentOrder | null> {
  const { state, lock, active, setState, identityRevision } = context;
  if (isUnresolved(state) !== (action === 'resume')) return null;
  const original = action === 'resume' ? state.intent : null;
  if (lock.current || !context.current() || !canStart(state) || !available()) return null;
  lock.current = true;
  const revision = identityRevision.current;
  setState((previous) => ({ ...previous, pending: true, error: null, quoteError: null }));
  const prepared: AuthResult<PaymentIntent> = original
    ? { ok: true, data: original }
    : await prepareIntent(context, preview);
  if (
    !isPreparationCurrent(context, revision) ||
    !available() ||
    (!prepared.ok && prepared.error.kind === 'aborted')
  ) {
    lock.current = false;
    if (active.current) setState((previous) => ({ ...previous, pending: false }));
    return null;
  }
  if (!prepared.ok) {
    lock.current = false;
    const { error } = prepared;
    setState((previous) => ({
      ...previous,
      pending: false,
      errorRevision: context.capabilityRevision,
      ...(isPaymentIdentityError(error)
        ? { error }
        : {
            quoteError: {
              currency: state.payCurrency,
              amount: state.amount,
              revision: context.capabilityRevision,
              error,
            },
          }),
    }));
    return null;
  }
  return createIntent(context, prepared.data, revision);
}

async function prepareIntent(
  context: TopupContext,
  preview: AuthResult<NowPreview> | null,
): Promise<AuthResult<PaymentIntent>> {
  const { state } = context;
  const cents = usdInputToCents(state.amount);
  if (
    !state.capabilities.ok ||
    !state.capabilities.data.paymentOptions.some(
      (option) => option.payCurrency === state.payCurrency,
    ) ||
    !isPayableAmount(cents, state.capabilities.data) ||
    cents === null
  )
    return { ok: false, error: { kind: 'validation' } };
  if (!preview) {
    const loaded = await callAuthAction(() =>
      context.loadPreview({
        amountUsdCents: cents,
        payCurrency: state.payCurrency,
        providers: ['nowpayments'],
      }),
    );
    if (!loaded.ok) return loaded;
    const result = loaded.data.methods.nowpayments;
    if (!result) return { ok: false, error: { kind: 'invalid-response' } };
    preview = result;
  }
  if (!preview.ok) return preview;
  const request = preview.data.checkoutRequest;
  if (request.amount_usd_cents !== cents || request.pay_currency !== state.payCurrency)
    return { ok: false, error: { kind: 'invalid-response' } };
  return {
    ok: true,
    data: {
      key: crypto.randomUUID(),
      amountUsdCents: request.amount_usd_cents,
      payCurrency: request.pay_currency,
      feeMode: request.fee_mode,
    },
  };
}

async function createIntent(
  context: TopupContext,
  original: PaymentIntent,
  revision: number,
): Promise<PaymentOrder | null> {
  const { scope, lock, setState, actions, active, identityRevision } = context;
  if (!context.current()) {
    lock.current = false;
    if (active.current) setState((previous) => ({ ...previous, pending: false }));
    return null;
  }
  const persisted = savePaymentIntent(scope, original);
  if (!persisted) {
    lock.current = false;
    setState((previous) => ({ ...previous, pending: false, saved: false }));
    return null;
  }
  setState((previous) => ({
    ...previous,
    pending: true,
    error: null,
    intent: original,
    order: null,
    legacyIntent: false,
    saved: persisted,
  }));
  const result = await callAuthAction(() => actions.create(original));
  lock.current = false;
  if (result.ok && context.currentScope())
    void invalidateTopupOrders(context.accountScope, result.data.order.id);
  if (!active.current) return null;
  if (revision !== identityRevision.current || !context.currentScope()) {
    setState((previous) => ({ ...previous, pending: false }));
    return null;
  }
  if (!result.ok) {
    handleCreateError(context, result.error);
    return null;
  }
  completeIntent(context, original, result.data.order);
  context.refreshCapabilities();
  return result.data.order;
}

function handleCreateError(context: TopupContext, error: AuthError) {
  const { state, scope, setState } = context;
  const code = error.upstreamCode;
  const rangeRejected = code === 'topup_amount_out_of_range';
  const correctable = code === 'invalid_amount' || code === 'invalid_pay_currency';
  const rejected =
    rangeRejected ||
    code === 'nowpayments_pending_order_limit' ||
    (correctable && !isUnresolved(state));
  const cleared = rejected && savePaymentIntent(scope, null);
  setState((previous) => ({
    ...previous,
    pending: false,
    errorRevision: context.capabilityRevision,
    error,
    ...(rejected ? { intent: null, saved: cleared } : {}),
  }));
  if (rangeRejected || correctable) context.refreshCapabilities();
}

function completeIntent(
  { scope, setState }: TopupContext,
  original: PaymentIntent,
  order: PaymentOrder,
) {
  const intent = { ...original, orderId: order.id };
  const saved = savePaymentIntent(scope, null);
  setState((previous) => ({
    ...previous,
    pending: false,
    intent,
    order,
    saved,
  }));
}

function useTopupLifecycle(capabilities: AuthResult<PaymentCapabilities>) {
  const active = useRef(false);
  const lock = useRef(false);
  const identityRevision = useRef(0);
  useLayoutEffect(() => {
    if (!capabilities.ok && isPaymentIdentityError(capabilities.error)) identityRevision.current++;
  }, [capabilities]);
  useEffect(() => {
    active.current = true;
    return () => deactivate(active, identityRevision);
  }, []);
  return { active, lock, identityRevision };
}
