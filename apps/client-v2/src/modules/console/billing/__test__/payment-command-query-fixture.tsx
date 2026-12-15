import { checkoutFor } from './checkout-controls';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, vi } from 'vitest';
import { useState } from 'react';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../payment-topup-panel';
import { useTopupOrdersQuery, usePaymentOrderQuery } from '../order-query';
import { useWalletQuery } from '../query';
import { previewData } from '../testing';
import type { PaymentActions, PaymentProvider } from '../payment-contract';
import type { StripeActions, StripeOrderPage } from '../stripe-contract';
import { stripeAttemptScope } from '../stripe-attempt-storage';
import { capabilities } from './payment-fixtures';
import { stripeCapabilities, createdCheckout } from './stripe-ui-fixtures';
import {
  fixture,
  fetcher,
  requestUrl,
  order,
  owner,
  history,
  advance,
} from './order-query-fixture';
import { mockCheckoutTab } from './payment-tab-fixture';

export function History({ name, initial }: { name: string; initial?: StripeOrderPage }) {
  const [snapshot] = useState(() =>
    initial
      ? { owner, result: { ok: true as const, data: initial }, dataUpdatedAt: Date.now() }
      : undefined,
  );
  const query = useTopupOrdersQuery({ page: 1, size: 20 }, snapshot);
  return (
    <output data-testid={name}>
      {query.data?.items[0]?.id ?? 'empty'}:{query.error?.kind}
    </output>
  );
}
export function Balance({ name }: { name: string }) {
  const [snapshot] = useState(() => ({
    owner,
    result: { ok: true as const, data: { userId: owner.id, balanceMicro: '10000' } },
    dataUpdatedAt: Date.now(),
  }));
  const query = useWalletQuery(snapshot);
  return (
    <output data-testid={name}>
      {query.data?.balanceMicro}:{query.error?.kind}
    </output>
  );
}
export function Detail({ name, id = order.id }: { name: string; id?: string }) {
  const [snapshot] = useState(() => ({
    owner,
    result: { ok: true as const, data: { ...order, id } },
    dataUpdatedAt: Date.now(),
  }));
  const query = usePaymentOrderQuery(id, snapshot);
  return (
    <output data-testid={name}>
      {query.data?.state}:{query.error?.kind}
    </output>
  );
}
export function display(
  options: {
    initial?: StripeOrderPage;
    detail?: boolean;
    unrelatedDetail?: boolean;
    historyRead?: () => Promise<Response>;
  } = {},
) {
  const f = fixture();
  const popup = mockCheckoutTab();
  const stripe = vi.fn<StripeActions['create']>().mockResolvedValue({
    ok: true,
    data: createdCheckout(20),
  });
  const now = vi.fn<PaymentActions['create']>().mockResolvedValue({
    ok: true,
    data: { order, reused: false },
  });
  fetcher.mockImplementation((url, init) => {
    const path = requestUrl(url);
    if (path.includes('/billing/orders?') && options.historyRead) return options.historyRead();
    let data;
    if (path.endsWith('/preview')) {
      data = previewData(JSON.parse(typeof init?.body === 'string' ? init.body : ''));
    } else if (path.endsWith('/stripe/capabilities')) {
      data = stripeCapabilities;
    } else if (path.endsWith('/nowpayments/capabilities')) {
      data = capabilities;
    } else if (path.includes('/nowpayments/orders/')) {
      data = order;
    } else if (path.endsWith('/wallet')) {
      data = { userId: owner.id, balanceMicro: '25000' };
    } else {
      ({ data } = history.result);
    }
    return Promise.resolve(Response.json({ ok: true, data }));
  });
  const content = (command = true) => (
    <f.Provider>
      <ConsoleTestProvider>
        {command && (
          <PaymentTopupPanel
            capabilities={{
              owner,
              result: { ok: true, data: capabilities },
              dataUpdatedAt: Date.now(),
            }}
            stripeCapabilities={{
              owner,
              result: { ok: true, data: stripeCapabilities },
              dataUpdatedAt: Date.now(),
            }}
            actions={{ create: now }}
            stripeActions={{ create: stripe }}
            scope={stripeAttemptScope(owner)}
          />
        )}
        <History name="history-one" initial={options.initial} />
        <History name="history-two" initial={options.initial} />
        <Balance name="wallet-one" />
        <Balance name="wallet-two" />
        {options.unrelatedDetail && (
          <Detail name="unrelated-detail" id="123e4567-e89b-42d3-a456-426614174001" />
        )}
        {options.detail && (
          <>
            <Detail name="detail-one" />
            <Detail name="detail-two" />
          </>
        )}
      </ConsoleTestProvider>
    </f.Provider>
  );
  const view = render(content());
  return { ...f, ...view, content, popup, stripe, now };
}
export async function start(provider: PaymentProvider) {
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  if (provider === 'stripe') {
    await advance(1);
    const action = checkoutFor('card');
    expect(action).toBeEnabled();
    fireEvent.click(action);
  } else {
    fireEvent.click(checkoutFor('crypto'));
    fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  }
  await advance(1);
}
export function reads(fragment: string) {
  return fetcher.mock.calls.filter(([url]) => requestUrl(url).includes(fragment));
}
