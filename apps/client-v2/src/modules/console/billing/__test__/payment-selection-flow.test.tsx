import { checkoutFor } from './checkout-controls';
import { BillingPage, type PaymentCapabilitiesRead } from '../testing/payment-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { PaymentActions } from '../payment-contract';
import { NowTopupHarness as TopupForm, retryNow } from './topup-harness';
import { capabilities, order, wallet } from './payment-fixtures';
import { OrderQueryTestProvider } from '../testing/order-query';
import { walletSnapshot } from '../testing/wallet-query';
import { stripeActions, stripeCapabilities, stripeOrder, stripePage } from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));

beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});

function setup() {
  const create = vi.fn<PaymentActions['create']>().mockResolvedValue({
    ok: true,
    data: { order, reused: false },
  });
  render(
    <ConsoleTestProvider>
      <TopupForm
        initial={{ ok: true, data: capabilities }}
        actions={{
          create,
          capabilities: vi.fn().mockResolvedValue({ ok: true, data: capabilities }),
        }}
      />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  return create;
}

test('the network dialog offers both supported networks before starting checkout', () => {
  const create = setup();
  const dialog = within(screen.getByRole('dialog', { name: 'Choose currency and network' }));
  expect(dialog.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
  expect(dialog.getByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
  expect(create).not.toHaveBeenCalled();
});

test('unavailable intent storage prevents an order from being created', async () => {
  const create = setup();
  const storage = vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
    throw new Error('blocked');
  });
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  expect(create).not.toHaveBeenCalled();
  expect(await screen.findByText(/cannot save your payment request/i)).toBeVisible();
  storage.mockRestore();
});

test('a rejected new network can be corrected before a new request', async () => {
  const create = setup();
  create.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'validation', upstreamCode: 'invalid_pay_currency', httpStatus: 400 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await screen.findByRole('alert');
  await waitFor(() => expect(screen.getByRole('button', { name: '$20' })).toBeEnabled());
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][0].payCurrency).toBe('usdcsol');
});

test('a rejection while retrying an uncertain request keeps the original intent', async () => {
  const create = setup();
  create.mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } });
  create.mockResolvedValueOnce({
    ok: false,
    error: { kind: 'validation', upstreamCode: 'invalid_pay_currency', httpStatus: 400 },
  });
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await screen.findByRole('alert');
  const [[original]] = create.mock.calls;
  retryNow();
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][0]).toEqual(original);
  await waitFor(() => expect(screen.getByRole('button', { name: '$20' })).toBeEnabled());
});

test('an account change hides the previous account payment form', async () => {
  const create = setup();
  create.mockResolvedValueOnce({ ok: false, error: { kind: 'session-changed' } });
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
});

test('capability refresh failure after creation keeps the original order accessible', async () => {
  const create = vi
    .fn<PaymentActions['create']>()
    .mockResolvedValue({ ok: true, data: { order, reused: false } });
  const stripe = stripeActions();
  const owner = { id: order.userId, issuer: 'core-a' };
  const historyOrder = {
    ...stripeOrder,
    userId: owner.id,
    tradeNo: order.id,
    paymentProvider: 'nowpayments',
    paymentMethod: 'usdttrc20',
  };
  stripe.list.mockResolvedValue({
    ok: true,
    data: { ...stripePage, total: 1, items: [historyOrder] },
  });
  render(
    <ConsoleTestProvider>
      <OrderQueryTestProvider owner={owner} load={stripe.list}>
        <BillingPage
          wallet={walletSnapshot({ ok: true, data: wallet }, owner)}
          capabilities={{ ok: true, data: capabilities }}
          actions={{
            create,
            capabilities: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } }),
          }}
          stripeCapabilities={{ ok: true, data: stripeCapabilities }}
          stripeActions={stripe}
          loadPreview={stripe.preview}
        />
      </OrderQueryTestProvider>
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$25' }));
  const cta = screen.getByRole('button', { name: /Stablecoin/i });
  await waitFor(() => expect(cta).toBeEnabled());
  fireEvent.click(cta);
  fireEvent.click(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await screen.findByRole('alert');
  expect(create).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('tab', { name: 'Payment history' }));
  const table = await screen.findByRole('table', { name: 'Payment orders' });
  expect(await within(table).findByTitle(order.id)).toBeVisible();
});

test('a completed order is followed by a new key only after another explicit payment', async () => {
  const create = setup();
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await waitFor(() => expect(create).toHaveBeenCalledOnce());
  fireEvent(window, new Event('blur'));
  fireEvent(window, new Event('focus'));
  const returned = await screen.findByRole('status', { name: 'Have you completed your payment?' });
  fireEvent.mouseEnter(screen.getByRole('region'));
  fireEvent.click(within(returned).getByRole('button', { name: 'Dismiss notification' }));
  expect(screen.getByRole('button', { name: '$20' })).toHaveAttribute('aria-pressed', 'true');
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await waitFor(() => expect(create).toHaveBeenCalledTimes(2));
  expect(create.mock.calls[1][0].key).not.toBe(create.mock.calls[0][0].key);
  expect(create.mock.calls[1][0].amountUsdCents).toBe('5000');
});

test('the previous order expiry does not reset the next payment network selection', async () => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-10-27T00:00:00Z'));
  const api = {
    create: vi.fn<PaymentActions['create']>().mockResolvedValue({
      ok: true,
      data: { order: { ...order, expiresAt: '2026-10-27T00:00:02Z' }, reused: false },
    }),
    capabilities: vi
      .fn<PaymentCapabilitiesRead>()
      .mockResolvedValue({ ok: true, data: capabilities }),
  };
  const view = render(
    <ConsoleTestProvider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
    await Promise.resolve();
  });
  fireEvent(window, new Event('blur'));
  fireEvent(window, new Event('focus'));
  fireEvent.mouseEnter(screen.getByRole('region'));
  fireEvent.click(
    within(screen.getByRole('status', { name: 'Have you completed your payment?' })).getByRole(
      'button',
      { name: 'Dismiss notification' },
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  fireEvent.click(checkoutFor('crypto'));
  await act(async () => {
    await vi.advanceTimersByTimeAsync(3000);
  });
  expect(screen.getByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(api.create.mock.calls[1][0]).toMatchObject({
    payCurrency: 'usdcsol',
    amountUsdCents: '5000',
  });
  view.unmount();
  vi.useRealTimers();
});
