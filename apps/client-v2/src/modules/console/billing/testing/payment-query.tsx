import { useLayoutEffect, useState, type ComponentProps, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AccountQueryProvider, QueryFocusBridge, type QueryOwner } from '../../../../lib/query';
import type { AuthResult } from '../../../auth';
import type { ConsoleRecoveryProvider as RecoveryProvider } from '../../account';
const { ConsoleRecoveryProvider } = await vi.importActual<{
  ConsoleRecoveryProvider: typeof RecoveryProvider;
}>('../../account');
import { useConsoleAccount } from '../../account';
import { BillingPage as RealBillingPage } from '../billing-page';
import { PaymentTopupPanel as Panel } from '../payment-topup-panel';
import type { PaymentActions, PaymentCapabilities } from '../payment-contract';
import type { StripeCapabilities } from '../stripe-contract';
import type { LoadTopupPreview } from '../topup-preview-contract';
import type { TopupOrdersInitial } from '../order-query';
import type { WalletInitial } from '../query';
import type { ConsoleQueryInitial } from '../../account/query';
import { previewData } from '../testing';

export function paymentSnapshot<T>(
  result: AuthResult<T>,
  owner: QueryOwner,
): ConsoleQueryInitial<T> {
  return { owner, result, dataUpdatedAt: Date.now() };
}
export type PaymentCapabilitiesRead = () => Promise<AuthResult<PaymentCapabilities>>;
interface Reads {
  capabilities?: PaymentCapabilitiesRead;
  preview?: LoadTopupPreview;
  stripeCapabilities?: () => Promise<AuthResult<StripeCapabilities>>;
}
export function PaymentQueryTestProvider({
  children,
  owner,
  reads,
}: {
  children: ReactNode;
  owner: QueryOwner;
  reads: Reads;
}) {
  const [state] = useState(() => createFixtureState(owner, reads));
  const [source] = useState(() => ({
    getIdentity: () => state.identity,
    subscribe: (notify: () => void) => {
      state.listeners.add(notify);
      return () => {
        state.listeners.delete(notify);
      };
    },
  }));
  useLayoutEffect(() => {
    state.update(owner, reads);
  }, [owner, state, reads]);
  useLayoutEffect(() => {
    const prior = vi.isMockFunction(globalThis.fetch)
      ? (vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch)
      : globalThis.fetch;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = url instanceof Request ? url.url : url.toString();
      if (path === '/api/console/billing/preview') {
        const input = JSON.parse(typeof init?.body === 'string' ? init.body : '');
        const result = (await state.reads.preview?.(input)) ?? {
          ok: true,
          data: previewData(input),
        };
        return Response.json(result);
      }
      if (path === '/api/console/billing/stripe/capabilities')
        return Response.json(await state.reads.stripeCapabilities?.());
      if (path === '/api/console/billing/nowpayments/capabilities')
        return Response.json(
          (await state.reads.capabilities?.()) ?? {
            ok: false,
            error: { kind: 'invalid-response' },
          },
        );
      return prior(url, init);
    });
    return () => fetcher.mockRestore();
  }, [state]);
  return (
    <ConsoleRecoveryProvider recover={() => Promise.resolve()}>
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        {children}
      </AccountQueryProvider>
    </ConsoleRecoveryProvider>
  );
}
interface Props extends Omit<
  ComponentProps<typeof Panel>,
  'capabilities' | 'stripeCapabilities' | 'actions'
> {
  capabilities: AuthResult<PaymentCapabilities>;
  stripeCapabilities: AuthResult<StripeCapabilities>;
  actions: Pick<PaymentActions, 'create'> & { capabilities: PaymentCapabilitiesRead };
  loadPreview: LoadTopupPreview;
}
export function PaymentTopupPanel({
  capabilities,
  stripeCapabilities,
  actions,
  loadPreview,
  ...props
}: Props) {
  const owner = useConsoleAccount();
  return (
    <PaymentQueryTestProvider
      owner={owner}
      reads={{
        capabilities: async () => (await actions.capabilities()) ?? capabilities,
        stripeCapabilities: () => Promise.resolve(stripeCapabilities),
        preview: loadPreview,
      }}
    >
      <Panel
        {...props}
        capabilities={paymentSnapshot(capabilities, owner)}
        stripeCapabilities={paymentSnapshot(stripeCapabilities, owner)}
        actions={{ create: actions.create }}
      />
    </PaymentQueryTestProvider>
  );
}

export function BillingPage({
  wallet,
  capabilities,
  stripeCapabilities,
  actions,
  loadPreview,
  orders,
  ...props
}: Omit<Props, 'scope'> & { wallet: WalletInitial; orders?: TopupOrdersInitial }) {
  const owner = useConsoleAccount();
  return (
    <PaymentQueryTestProvider
      owner={owner}
      reads={{
        capabilities: actions.capabilities,
        stripeCapabilities: () => Promise.resolve(stripeCapabilities),
        preview: loadPreview,
      }}
    >
      <RealBillingPage
        {...props}
        wallet={{ ...wallet, owner }}
        orders={orders ? { ...orders, owner } : undefined}
        capabilities={paymentSnapshot(capabilities, owner)}
        stripeCapabilities={paymentSnapshot(stripeCapabilities, owner)}
        actions={{ create: actions.create }}
      />
    </PaymentQueryTestProvider>
  );
}

function createFixtureState(owner: QueryOwner, reads: Reads) {
  const state = {
    reads,
    identity: { status: 'authenticated' as const, owner: { ...owner }, revision: 0 },
    listeners: new Set<() => void>(),
  };
  return {
    get reads() {
      return state.reads;
    },
    get identity() {
      return state.identity;
    },
    listeners: state.listeners,
    update(nextOwner: QueryOwner, nextReads: Reads) {
      state.reads = nextReads;
      if (
        state.identity.owner.id === nextOwner.id &&
        state.identity.owner.issuer === nextOwner.issuer
      )
        return;
      state.identity = {
        status: 'authenticated',
        owner: { ...nextOwner },
        revision: state.identity.revision + 1,
      };
      for (const notify of state.listeners) notify();
    },
  };
}
