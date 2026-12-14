import { checkoutFor } from './checkout-controls';
import type { PaymentOrderRead } from '../testing/order-query';
import type { PaymentCapabilitiesRead } from '../testing/payment-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { PaymentActions } from '../payment-contract';
import { paymentIntentScope } from '../payment-intent-storage';
import { NowTopupHarness as TopupForm, retryNow } from './topup-harness';
import { PaymentOrderPage } from '../testing/order-query';
import { capabilities, order, wallet } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
const Provider = ({ children }: { children: React.ReactNode }) => (
  <ConsoleTestProvider>{children}</ConsoleTestProvider>
);
function actions() {
  return {
    capabilities: vi
      .fn<PaymentCapabilitiesRead>()
      .mockResolvedValue({ ok: true, data: capabilities }),
    create: vi
      .fn<PaymentActions['create']>()
      .mockResolvedValue({ ok: true, data: { order, reused: false } }),
  };
}

test('selected stablecoin network survives an interrupted creation and explicit retry', async () => {
  const api = actions();
  api.create.mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } });
  const view = render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
  await screen.findByRole('alert');
  const [[original]] = api.create.mock.calls;
  expect(original).toMatchObject({ amountUsdCents: '2000', payCurrency: 'usdcsol' });
  view.unmount();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  expect(screen.getByText(/20.00.*USDC.*Solana/)).toBeVisible();
  retryNow();
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][0]).toEqual(original);
});

test('the backend decides the pending order limit and its rejection is shown', async () => {
  const api = actions();
  api.create.mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 409, upstreamCode: 'nowpayments_pending_order_limit' },
  });
  render(
    <Provider>
      <TopupForm
        initial={{ ok: true, data: { ...capabilities, pendingOrderCount: '50' } }}
        actions={api}
      />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  expect(screen.queryByText(/Pending orders:/)).not.toBeInTheDocument();
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('reached the pending order limit');
  expect(api.create).toHaveBeenCalledOnce();
  expect(screen.getByRole('button', { name: '$20' })).toBeEnabled();
});

test('checkout disappears when its payment window ends and the original order is refreshed', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
  const timedOrder = { ...order, expiresAt: '2026-10-27T00:00:02Z' };
  const read = vi.fn<PaymentOrderRead>().mockResolvedValue({
    ok: true,
    data: { ...timedOrder, paymentWindowExpired: true, checkoutUrl: null },
  });
  const view = render(
    <Provider>
      <WalletQueryTestProvider read={vi.fn()}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: true, data: timedOrder }}
          read={read}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByRole('link', { name: 'Go to payment' })).toBeVisible();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(2000);
  });
  expect(screen.queryByRole('link', { name: 'Go to payment' })).not.toBeInTheDocument();
  expect(screen.getByText(/Payment window ended/)).toBeVisible();
  expect(read).toHaveBeenCalledOnce();
  view.unmount();
  vi.useRealTimers();
});

test('an unresolved legacy request cannot be overwritten by a new payment after upgrade', () => {
  const scope = paymentIntentScope({ id: '9007199254740993', issuer: 'core-a' });
  const original = JSON.stringify({
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '2000',
  });
  sessionStorage.setItem(scope, original);
  const api = actions();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  expect(screen.getByRole('button', { name: 'Start another top up' })).toBeEnabled();
  expect(screen.getByText(/earlier payment request/)).toBeVisible();
  expect(sessionStorage.getItem(scope)).toBe(original);
  expect(api.create).not.toHaveBeenCalled();
});
