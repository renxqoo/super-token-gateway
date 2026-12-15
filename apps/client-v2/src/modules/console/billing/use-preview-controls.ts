'use client';

import { hashKey, onlineManager } from '@tanstack/react-query';
import { useLayoutEffect, useMemo, useRef, type RefObject } from 'react';
import {
  accountQueryKey,
  useAccountQueryScope,
  QueryReadError,
  isQueryCancellation,
} from '../../../lib/query';
import type { PaymentProvider, PayCurrency, PaymentOption } from './payment-contract';
import type { AuthResult } from '../../auth';
import type { TopupPreview, TopupPreviewInput } from './topup-preview-contract';
import { previewQueryKey, readProviderPreview, type useProviderPreview } from './preview-query';
import { clearInactivePreview, previewPreparations } from './use-preview-input';

type Scope = ReturnType<typeof useAccountQueryScope>;
type PreviewQuery = ReturnType<typeof useProviderPreview>;
interface Context {
  scope: Scope;
  preparations: Set<string>;
  queries: PreviewQuery[];
  snapshots: Record<PaymentProvider, Preparation>;
  latest: RefObject<Record<PaymentProvider, Preparation>>;
}
interface Preparation {
  amountUsdCents: string | null;
  enabled: boolean;
  source: unknown;
  payCurrency?: PayCurrency;
}
interface Input {
  amountUsdCents: string | null;
  payCurrency: PayCurrency;
  paymentOptions?: PaymentOption[];
  stripeEnabled: boolean;
  nowEnabled: boolean;
  source: { stripe: unknown; nowpayments: unknown };
}
export function usePreviewControls(input: Input, queries: PreviewQuery[]) {
  const scope = useAccountQueryScope();
  const preparations = previewPreparations(scope.client);
  const { source } = input;
  const { snapshots, latest } = usePreparationSnapshots(input);
  const networkQuote = useNetworkCheckoutQuote(scope, snapshots.nowpayments);
  const previous = useRef({ source, keys: queries.map((query) => query.key) });
  useLayoutEffect(() => {
    for (const [index, provider] of (['stripe', 'nowpayments'] as const).entries()) {
      if (previous.current.source[provider] === source[provider]) continue;
      const key = previous.current.keys[index];
      void scope.client.cancelQueries({ queryKey: key, exact: true });
      scope.client.removeQueries({ queryKey: key, exact: true });
    }
    previous.current = { source, keys: queries.map((query) => query.key) };
  }, [source, scope, queries]);
  return {
    preparations,
    prepare: (value: TopupPreviewInput) => {
      if (
        validPreparation(value) &&
        value.providers[0] === 'nowpayments' &&
        value.payCurrency !== input.payCurrency &&
        input.paymentOptions?.some((option) => option.payCurrency === value.payCurrency)
      )
        return networkQuote(value);
      return preparePreview({ scope, preparations, queries, snapshots, latest }, value);
    },
    refresh: (enabled: boolean, active: PreviewQuery[]) => {
      if (enabled) void refreshPreviews(scope, active);
    },
  };
}
function useNetworkCheckoutQuote(scope: Scope, snapshot: Preparation) {
  const pending = useRef<readonly unknown[] | null>(null);
  const latest = useRef<Preparation | null>(null);
  const { client, epoch, owner } = scope;
  useLayoutEffect(() => {
    latest.current = snapshot;
    return () => {
      latest.current = null;
      if (pending.current) void client.cancelQueries({ queryKey: pending.current, exact: true });
    };
  }, [snapshot, client]);
  const currentScope = scope.capture();
  return async (input: TopupPreviewInput): Promise<AuthResult<TopupPreview>> => {
    const current = () => latest.current === snapshot && currentScope();
    if (
      !owner ||
      !current() ||
      !snapshot.enabled ||
      snapshot.amountUsdCents !== input.amountUsdCents ||
      pending.current
    )
      return { ok: false, error: { kind: 'aborted' } };
    if (!onlineManager.isOnline()) return { ok: false, error: { kind: 'network' } };
    const key = accountQueryKey(epoch, [
      ...previewQueryKey(owner, 'nowpayments', input),
      'checkout',
    ]);
    pending.current = key;
    try {
      const data = await client.fetchQuery({
        queryKey: key,
        staleTime: 0,
        gcTime: 0,
        retry: false,
        networkMode: 'always',
        queryFn: ({ signal }) =>
          readProviderPreview(owner, input, { provider: 'nowpayments', signal }),
      });
      if (!current()) return { ok: false, error: { kind: 'aborted' } };
      if (data.provider !== 'nowpayments')
        return { ok: false, error: { kind: 'invalid-response' } };
      return { ok: true, data: { ...input, methods: { nowpayments: { ok: true, data } } } };
    } catch (error) {
      return preparationFailure(error);
    } finally {
      client.removeQueries({ queryKey: key, exact: true });
      pending.current = null;
    }
  };
}
function usePreparationSnapshots(input: Input) {
  const { source } = input;
  const stripe = useMemo(
    () => ({
      amountUsdCents: input.amountUsdCents,
      enabled: input.stripeEnabled,
      source: source.stripe,
    }),
    [input.amountUsdCents, input.stripeEnabled, source.stripe],
  );
  const nowpayments = useMemo(
    () => ({
      amountUsdCents: input.amountUsdCents,
      enabled: input.nowEnabled,
      source: source.nowpayments,
      payCurrency: input.payCurrency,
    }),
    [input.amountUsdCents, input.nowEnabled, source.nowpayments, input.payCurrency],
  );
  const snapshots = { stripe, nowpayments };
  const latest = useRef(snapshots);
  useLayoutEffect(() => {
    latest.current = snapshots;
  });
  return { snapshots, latest };
}
async function preparePreview(
  context: Context,
  value: TopupPreviewInput,
): Promise<AuthResult<TopupPreview>> {
  const { scope, preparations, queries } = context;
  const { owner } = scope;
  if (!owner || !validPreparation(value)) return { ok: false, error: { kind: 'aborted' } };
  const [provider] = value.providers;
  const current = capturePreparation(context, value, provider);
  if (!current()) return { ok: false, error: { kind: 'aborted' } };
  const query = queries.find((candidate) => candidate.provider === provider);
  if (!query) return { ok: false, error: { kind: 'aborted' } };
  const { key } = query;
  const hash = hashKey(key);
  if (preparations.has(hash)) return { ok: false, error: { kind: 'aborted' } };
  preparations.add(hash);
  try {
    if (!onlineManager.isOnline()) return { ok: false, error: { kind: 'network' } };
    await scope.client.cancelQueries({ queryKey: key, exact: true });
    scope.client.removeQueries({ queryKey: key, exact: true });
    if (!current()) return { ok: false, error: { kind: 'aborted' } };
    if (!onlineManager.isOnline()) return { ok: false, error: { kind: 'network' } };
    const result = await query.refetch({ cancelRefetch: true });
    if (!current()) return { ok: false, error: { kind: 'aborted' } };
    return preparedPreview(value, provider, result);
  } catch (error) {
    return preparationFailure(error);
  } finally {
    preparations.delete(hash);
    await clearInactivePreview(scope.client, hash, preparations);
  }
}
function preparationFailure(error: unknown): AuthResult<never> {
  return {
    ok: false,
    error:
      error instanceof QueryReadError
        ? error
        : { kind: isQueryCancellation(error) ? 'aborted' : 'network' },
  };
}
function preparedPreview(
  value: TopupPreviewInput,
  provider: PaymentProvider,
  result: Awaited<ReturnType<PreviewQuery['refetch']>>,
): AuthResult<TopupPreview> {
  if (result.error) throw result.error;
  if (!result.data || !('data' in result.data))
    return { ok: false, error: { kind: 'invalid-response' } };
  return {
    ok: true,
    data: { ...value, methods: { [provider]: { ok: true, data: result.data.data } } },
  };
}
function capturePreparation(
  { scope, snapshots, latest }: Context,
  value: TopupPreviewInput,
  provider: PaymentProvider,
) {
  const snapshot = snapshots[provider];
  const currentScope = scope.capture();
  return () =>
    currentScope() &&
    latest.current[provider] === snapshot &&
    snapshot.enabled &&
    snapshot.amountUsdCents === value.amountUsdCents &&
    (provider === 'stripe' || snapshot.payCurrency === value.payCurrency);
}
async function refreshPreviews(scope: Scope, queries: PreviewQuery[]) {
  const current = scope.capture();
  if (!current()) return;
  for (const query of queries) {
    await scope.client.cancelQueries({ queryKey: query.key, exact: true });
    if (!current()) return;
    scope.client.removeQueries({ queryKey: query.key, exact: true });
    void query.refetch();
  }
}

function validPreparation(
  value: TopupPreviewInput,
): value is TopupPreviewInput & { providers: [PaymentProvider] } {
  return value.providers?.length === 1 && /^[1-9]\d*$/.test(value.amountUsdCents);
}
