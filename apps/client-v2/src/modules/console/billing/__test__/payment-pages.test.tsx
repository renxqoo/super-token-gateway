import { checkoutFor, quotedCheckout } from './checkout-controls';
import type { PaymentOrderRead } from '../testing/order-query';
import type { PaymentCapabilitiesRead } from '../testing/payment-query';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { PaymentActions } from '../payment-contract';
import { NowTopupHarness as TopupForm, StripeTopupHarness } from './topup-harness';
import { PaymentOrderDetails } from '../payment-order-details';
import { PaymentOrderPage } from '../testing/order-query';
import { RechargeOrdersPage } from '../testing/order-query';
import { stripeActions, stripeCapabilities, stripeOrder, stripePage } from './stripe-ui-fixtures';
import { paymentIntentScope, readPaymentIntent } from '../payment-intent-storage';
import { capabilities, order, wallet } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

const { push, navigate } = vi.hoisted(() => ({ push: vi.fn(), navigate: vi.fn() }));
vi.mock('../../../../lib/navigation', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  useRouter: () => ({ push }),
}));
vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  Object.defineProperty(window, 'opener', { value: null, writable: true, configurable: true });
  navigate.mockReset();
  vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  mockCheckoutTab().replace.mockImplementation(navigate);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
const Provider = ({ children }: { children: React.ReactNode }) => (
  <ConsoleTestProvider>{children}</ConsoleTestProvider>
);
const scope = paymentIntentScope({ id: '9007199254740993', issuer: 'core-a' });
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

function startPayment() {
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
}

test('a $25.01 stablecoin top up shows the quoted dollar amount and saves its key before submission', async () => {
  const api = actions();
  const pending = Promise.withResolvers<Awaited<ReturnType<PaymentActions['create']>>>();
  api.create.mockImplementation((intent) => {
    expect(readPaymentIntent(scope)).toEqual(intent);
    return pending.promise;
  });
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '25.01' } });
  expect(await quotedCheckout('crypto', /\$25\.01 Before fees: 2,501 credits$/)).toBeVisible();
  fireEvent.click(checkoutFor('crypto'));
  const submit = screen.getByRole('button', { name: 'USDT · TRON (TRC20)' });
  act(() => {
    fireEvent.click(submit);
    fireEvent.click(submit);
  });
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(checkoutFor('crypto')).toBeDisabled();
  await act(async () => {
    pending.resolve({ ok: true, data: { order, reused: false } });
    await pending.promise;
  });
  expect(navigate.mock.calls[0]).toEqual([order.checkoutUrl]);
  expect(readPaymentIntent(scope)).toBeNull();
});

test('network failure and refresh preserve the original cents and idempotency key for explicit retry', async () => {
  const api = actions();
  api.create.mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } });
  const view = render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '25.01' } });
  startPayment();
  await screen.findByRole('alert');
  const [[first]] = api.create.mock.calls;
  view.unmount();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('');
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Amount (USD)')).toBeEnabled();
  expect(screen.getByText(/25.01.*USDT.*TRON/)).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][0]).toEqual(first);
});

test('a conflict retains the original intent for explicit retry', async () => {
  const api = actions();
  api.create.mockResolvedValue({
    ok: false,
    error: { kind: 'business', upstreamCode: 'idempotency_conflict', httpStatus: 409 },
  });
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '25.01' } });
  startPayment();
  expect(await screen.findByRole('alert')).toHaveTextContent('original request conflicts');
  expect(api.create).toHaveBeenCalledOnce();
  const firstKey = api.create.mock.calls[0][0].key;
  expect(screen.queryByRole('button', { name: 'Start another top up' })).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
  await waitFor(() => expect(api.create).toHaveBeenCalledTimes(2));
  expect(api.create.mock.calls[1][0].amountUsdCents).toBe('2501');
  expect(api.create.mock.calls[1][0].key).toBe(firstKey);
});

test('provider capabilities disable creation independently of the generic payment flag', async () => {
  const api = actions();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: { ...capabilities, enabled: false } }} actions={api} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
  expect(api.create).not.toHaveBeenCalled();
});

test.each([
  ['4.99', true],
  ['1000.01', true],
  ['5.001', false],
  ['1e2', false],
] as const)('invalid amount %s cannot create an invoice', (value, parsed) => {
  const api = actions();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value } });
  if (parsed) {
    const method = checkoutFor('crypto');
    expect(method).toBeDisabled();
    fireEvent.click(method);
  } else {
    expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  }
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test.each(['confirmed', 'sending', 'partially_paid', 'finished', 'refunded'] as const)(
  'provider status %s never claims credits arrived',
  (latestPaymentStatus) => {
    render(
      <Provider>
        <PaymentOrderDetails order={{ ...order, latestPaymentStatus }} />
      </Provider>,
    );
    expect(screen.getByRole('status')).toHaveTextContent('Awaiting credit');
    expect(screen.queryByText('Credited')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to payment' })).toHaveAttribute(
      'href',
      order.checkoutUrl,
    );
  },
);

test.each(['creating', 'unknown', 'paid', 'expired', 'failed'] as const)(
  'order state %s never exposes checkout even if a URL is present',
  (state) => {
    render(
      <Provider>
        <PaymentOrderDetails order={{ ...order, state }} />
      </Provider>,
    );
    expect(screen.queryByRole('link', { name: 'Go to payment' })).not.toBeInTheDocument();
  },
);

test('paid refreshes the wallet from Core without adding the quoted credits locally', async () => {
  const read = vi.fn<PaymentOrderRead>().mockResolvedValue({
    ok: true,
    data: { ...order, state: 'paid', latestPaymentStatus: 'finished' },
  });
  const loadWallet = vi.fn().mockResolvedValue({
    ok: true,
    data: { ...wallet, balanceMicro: '90000' },
  });
  render(
    <Provider>
      <WalletQueryTestProvider read={loadWallet}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: true, data: order }}
          read={read}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(loadWallet).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  await waitFor(() =>
    expect(screen.getByText('Balance').parentElement).toHaveTextContent('9.0000 Credits'),
  );
  expect(screen.getByRole('status')).toHaveTextContent('Credited');
});

test('an inaccessible order reports 404 and never invokes an admin API', () => {
  render(
    <Provider>
      <WalletQueryTestProvider read={vi.fn()}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: false, error: { kind: 'business', httpStatus: 404 } }}
          read={vi.fn()}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent('belongs to another account');
  expect(screen.queryByRole('link', { name: 'Go to payment' })).not.toBeInTheDocument();
});

test('payment orders with creation and paid dates render without an undefined formatter', () => {
  const paidOrder = {
    ...stripeOrder,
    status: 'success' as const,
    completedAt: '2026-10-26T09:01:00Z',
  };
  render(
    <Provider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [paidOrder] } }}
        load={vi.fn()}
      />
    </Provider>,
  );
  const table = screen.getByRole('table', { name: 'Payment orders' });
  expect([...table.querySelectorAll('time')].map((time) => time.getAttribute('datetime'))).toEqual([
    '2026-11-09T08:00:00.000Z',
    '2026-10-26T09:01:00Z',
  ]);
  expect(table).toHaveTextContent('Credited');
});

const standardCreditsByPreset = [
  ['10', '1,000'],
  ['20', '2,000'],
  ['50', '5,000'],
  ['100', '10,000'],
  ['25', '2,500'],
  ['500', '50,000'],
] as const;

test('six preset amounts show their standard credits before the customer chooses a payment method', () => {
  const api = stripeActions();
  render(
    <Provider>
      <StripeTopupHarness
        initial={{ ok: true, data: stripeCapabilities }}
        actions={api}
        scope="preset-credits"
      />
    </Provider>,
  );
  const presets = within(screen.getByRole('group', { name: 'Choose a payment amount' }));
  expect(presets.getAllByRole('button')).toHaveLength(6);
  for (const [amount, credits] of standardCreditsByPreset) {
    const card = presets.getByRole('button', { name: `$${amount}` });
    const creditLabel = new RegExp(`\\b${credits}(?:\\.00)?\\s+credits\\b`, 'i');
    expect(card).toHaveTextContent(creditLabel);
    expect(card).toHaveAccessibleDescription(creditLabel);
    expect(card).toHaveAttribute('aria-pressed', 'false');
  }
  expect(api.preview).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
});

test('preset payment amounts quote each offered value and submit the chosen exact cents', async () => {
  const api = actions();
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={api} />
    </Provider>,
  );
  for (const [amount, credits] of standardCreditsByPreset) {
    const button = screen.getByRole('button', { name: `$${amount}` });
    fireEvent.click(button);
    expect(button).toHaveAttribute('aria-pressed', 'true');
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue(`${amount}.00`);
    expect(
      await quotedCheckout('card', `Payment amount $${amount}.00 Expected ${credits} credits`),
    ).toBeVisible();
  }
  startPayment();
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  expect(api.create.mock.calls[0][0].amountUsdCents).toBe('50000');
});

test('preset amounts remain editable outside NOW Core limits and only its channel is disabled', async () => {
  render(
    <Provider>
      <TopupForm
        initial={{
          ok: true,
          data: { ...capabilities, minAmountUsdCents: '2000', maxAmountUsdCents: '10000' },
        }}
        actions={actions()}
      />
    </Provider>,
  );
  expect(screen.getByRole('button', { name: '$10' })).toBeEnabled();
  expect(screen.getByRole('button', { name: '$500' })).toBeEnabled();
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '50.01' } });
  expect(await quotedCheckout('crypto', /\$50\.01 Before fees: 5,001 credits$/)).toBeVisible();
  expect(screen.getByRole('button', { name: '$50' })).toHaveAttribute('aria-pressed', 'false');
});

test('the custom amount stays visible and switches to the exact value when choosing a preset', () => {
  render(
    <Provider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={actions()} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value: '90.50' } });
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('20.00');
});

test('the order status choice navigates to payment orders without querying the order or crediting the wallet', async () => {
  const read = vi.fn<PaymentOrderRead>();
  const loadWallet = vi.fn();
  render(
    <Provider>
      <WalletQueryTestProvider read={loadWallet}>
        <PaymentOrderPage
          id={order.id}
          initial={{ ok: true, data: order }}
          read={read}
          initialWallet={walletSnapshot({ ok: true, data: wallet })}

          returned
        />
      </WalletQueryTestProvider>
    </Provider>,
  );
  const dialog = await screen.findByRole('status', { name: 'Have you completed your payment?' });
  expect(dialog).not.toHaveTextContent('We are checking');
  expect(screen.getByRole('link', { name: 'View order status' })).toHaveAttribute(
    'href',
    '/console/billing?tab=orders',
  );
  expect(read).not.toHaveBeenCalled();
  expect(loadWallet).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: 'Not paid' })).toBeVisible();
});
