import { useLayoutEffect, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { vi } from 'vitest';
import { AccountQueryProvider, QueryFocusBridge, type QueryOwner } from '../../../../lib/query';
import type { AuthResult } from '../../../auth';
import { PaymentOrderPage as OrderPage } from '../payment-order-page';
import { RechargeOrdersPage as OrdersPage } from '../recharge-orders-page';
import type { PaymentOrder } from '../payment-contract';
import type { StripeOrderPage, StripeOrderQuery } from '../stripe-contract';
import type { ConsoleQueryInitial } from '../../account/query';

export type PaymentOrderRead = (id: string) => Promise<AuthResult<PaymentOrder>>;
export type TopupOrdersRead = (input: StripeOrderQuery) => Promise<AuthResult<StripeOrderPage>>;
const timestamps = new WeakMap<object, number>();
function snapshot<T>(result: AuthResult<T>, owner: QueryOwner): ConsoleQueryInitial<T> {
  const dataUpdatedAt = timestamps.get(result) ?? Date.now();
  timestamps.set(result, dataUpdatedAt);
  return { owner, result, dataUpdatedAt };
}
export function OrderQueryTestProvider({
  owner,
  read,
  load,
  children,
}: {
  owner: QueryOwner;
  read?: PaymentOrderRead;
  load?: TopupOrdersRead;
  children: ReactNode;
}) {
  const operations = useRef({ read, load });
  useLayoutEffect(() => {
    operations.current = { read, load };
  }, [read, load]);
  const [source] = useState(() => ({
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  }));
  useLayoutEffect(() => {
    const prior = vi.isMockFunction(globalThis.fetch)
      ? (vi.mocked(globalThis.fetch).getMockImplementation() ?? globalThis.fetch)
      : globalThis.fetch;
    const fetcher = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const path = url instanceof Request ? url.url : url.toString();
      if (path.startsWith('/api/console/billing/nowpayments/orders/'))
        return Response.json(await operations.current.read?.(path.split('/').at(-1) ?? ''));
      if (path.startsWith('/api/console/billing/orders?')) {
        const parameters = new URL(path, 'https://oneaster.test').searchParams;
        return Response.json(
          await operations.current.load?.({
            page: Number(parameters.get('page')),
            size: Number(parameters.get('size')),
          }),
        );
      }
      return prior(url, init);
    });
    return () => fetcher.mockRestore();
  }, []);
  return (
    <AccountQueryProvider source={source}>
      <QueryFocusBridge />
      {children}
    </AccountQueryProvider>
  );
}
export function PaymentOrderPage({
  initial,
  read,
  ...props
}: Omit<ComponentProps<typeof OrderPage>, 'initial'> & {
  initial: AuthResult<PaymentOrder>;
  read: PaymentOrderRead;
}) {
  const { owner } = props.initialWallet;
  return (
    <OrderQueryTestProvider owner={owner} read={read}>
      <OrderPage
        {...props}
        capabilities={
          props.capabilities ?? snapshot({ ok: false, error: { kind: 'forbidden' } }, owner)
        }
        initial={snapshot(initial, owner)}
      />
    </OrderQueryTestProvider>
  );
}
export function RechargeOrdersPage({
  initial,
  load,
}: {
  initial: AuthResult<StripeOrderPage>;
  load: TopupOrdersRead;
}) {
  const owner = {
    id: initial.ok ? (initial.data.items[0]?.userId ?? '42') : '42',
    issuer: 'https://core.example',
  };
  return (
    <OrderQueryTestProvider owner={owner} load={load}>
      <OrdersPage initial={snapshot(initial, owner)} />
    </OrderQueryTestProvider>
  );
}
