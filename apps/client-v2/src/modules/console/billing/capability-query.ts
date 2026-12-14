'use client';

import {
  queryGcTime,
  readQueryResult,
  QueryReadError,
  useAccountQueryScope,
  type QueryOwner,
} from '../../../lib/query';
import { useConsoleQuery, type ConsoleQueryInitial } from '../account/query';
import type { AuthError, AuthResult } from '../../auth';
import type { PaymentCapabilities, PaymentProvider } from './payment-contract';
import type { StripeCapabilities } from './stripe-contract';
import { paymentCapabilitiesSchema, stripeCapabilitiesSchema } from './billing-read-schema';

const paymentSeed = createCapabilitySeed<PaymentCapabilities>();
const stripeSeed = createCapabilitySeed<StripeCapabilities>();

export type PaymentCapabilitiesInitial = ConsoleQueryInitial<PaymentCapabilities>;
export type StripeCapabilitiesInitial = ConsoleQueryInitial<StripeCapabilities>;
export function capabilityQueryKey(owner: QueryOwner, provider: PaymentProvider) {
  return ['account', owner.issuer ?? null, owner.id, 'billing', provider, 'capabilities'] as const;
}
export function usePaymentCapabilities(initial?: PaymentCapabilitiesInitial) {
  return useCapabilityQuery(
    'nowpayments',
    (value) => paymentCapabilitiesSchema.parse(value),
    initial ? { ...initial, result: paymentSeed(initial.result) } : undefined,
  );
}
export function useStripeCapabilities(initial?: StripeCapabilitiesInitial) {
  return useCapabilityQuery(
    'stripe',
    (value) => stripeCapabilitiesSchema.parse(value),
    initial ? { ...initial, result: stripeSeed(initial.result) } : undefined,
  );
}
function useCapabilityQuery<T>(
  provider: PaymentProvider,
  parse: (value: unknown) => T,
  initial?: ConsoleQueryInitial<{ value: T; readId: string }>,
) {
  const scope = useAccountQueryScope();
  const owner = scope.owner ?? initial?.owner;
  const query = useConsoleQuery({
    queryKey: owner
      ? capabilityQueryKey(owner, provider)
      : ['account-unconfirmed', 'billing', provider, 'capabilities'],
    queryFn: ({ signal }) => {
      if (!owner) throw new QueryReadError({ kind: 'aborted' });
      return readQueryResult(`/api/console/billing/${provider}/capabilities`, {
        signal,
        parse,
        init: { headers: billingOwnerHeaders(owner) },
      }).then((value) => ({ value, readId: crypto.randomUUID() }));
    },
    initial,
    staleTime: 300000,
    gcTime: queryGcTime(900000),
    refetchOnWindowFocus: true,
    refetchOnReconnect: true,
  });
  return {
    ...query,
    data: query.data?.value,
    revision: `${query.data?.readId}:${query.errorUpdatedAt}`,
  };
}
export function billingOwnerHeaders(owner: QueryOwner) {
  return {
    'X-OneAster-Owner': owner.id,
    ...(owner.issuer === undefined ? {} : { 'X-OneAster-Issuer': owner.issuer }),
  };
}
export function capabilityResult<T>(data: T | undefined, error: AuthError | null): AuthResult<T> {
  return data !== undefined
    ? { ok: true, data }
    : { ok: false, error: error ?? { kind: 'aborted' } };
}

function createCapabilitySeed<T>() {
  const seeds = new WeakMap<object, AuthResult<{ value: T; readId: string }>>();
  return (result: AuthResult<T>) => {
    let seed = seeds.get(result);
    if (!seed) {
      seed = result.ok ? { ok: true, data: { value: result.data, readId: 'ssr' } } : result;
      seeds.set(result, seed);
    }
    return seed;
  };
}
