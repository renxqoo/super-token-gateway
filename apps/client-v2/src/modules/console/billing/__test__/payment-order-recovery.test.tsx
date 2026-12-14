import type { PaymentOrderRead } from '../testing/order-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentOrderPage } from '../testing/order-query';
import { RechargeOrdersPage } from '../testing/order-query';
import { stripeOrder, stripePage } from './stripe-ui-fixtures';
import { order, wallet } from './payment-fixtures';

vi.mock('../../account', () => ({ useConsoleErrorRecovery: vi.fn() }));
const Provider = ({ children }: { children: React.ReactNode }) => (
  <ConsoleTestProvider>{children}</ConsoleTestProvider>
);

test('an order list refresh failure keeps the last successful page visible', async () => {
  const load = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } });
  render(
    <Provider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [stripeOrder] } }}
        load={load}
      />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await screen.findByRole('alert');
  expect(screen.getByText('321')).toBeVisible();
});

test('an order refresh failure keeps the last known order visible with an error', async () => {
  const read = vi
    .fn<PaymentOrderRead>()
    .mockResolvedValue({ ok: false, error: { kind: 'network' } });
  render(
    <Provider>
      <WalletQueryTestProvider read={vi.fn()}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: true, data: order }}
          read={read}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await screen.findByRole('alert');
  expect(screen.getByText(order.id)).toBeVisible();
  expect(screen.getByRole('link', { name: 'Go to payment' })).toBeVisible();
});

test.each([
  { kind: 'unauthenticated' as const, httpStatus: 401 },
  { kind: 'forbidden' as const, httpStatus: 403 },
  { kind: 'business' as const, httpStatus: 404 },
  { kind: 'session-changed' as const },
])(
  'an inaccessible order no longer exposes a cached payment link after $httpStatus',
  async (error) => {
    const read = vi.fn<PaymentOrderRead>().mockResolvedValue({ ok: false, error });
    render(
      <Provider>
        <WalletQueryTestProvider read={vi.fn()}>
          <PaymentOrderPage
            id={order.id}
            initial={{ ok: true, data: order }}
            read={read}
            initialWallet={walletSnapshot({ ok: true, data: wallet })}
          />
        </WalletQueryTestProvider>
      </Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('link', { name: 'Go to payment' })).not.toBeInTheDocument();
  },
);

test('partial confirmed credits refresh the wallet even while the order is credit_pending', async () => {
  const read = vi.fn<PaymentOrderRead>().mockResolvedValue({
    ok: true,
    data: {
      ...order,
      state: 'credit_pending',
      creditMicro: '12345',
      creditedCredits: '1.2345',
      creditStatus: 'partial',
      checkoutUrl: null,
    },
  });
  const loadWallet = vi.fn().mockResolvedValue({
    ok: true,
    data: { ...wallet, balanceMicro: '12345' },
  });
  render(
    <Provider>
      <WalletQueryTestProvider read={loadWallet}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: true, data: { ...order, creditMicro: '0', creditedCredits: '0.0000' } }}
          read={read}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(loadWallet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  expect(screen.queryByRole('link', { name: 'Go to payment' })).not.toBeInTheDocument();
});
