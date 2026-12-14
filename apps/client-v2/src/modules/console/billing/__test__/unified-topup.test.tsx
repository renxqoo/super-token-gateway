import { checkoutFor, quotedCheckout } from './checkout-controls';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import { PaymentTopupPanel } from '../testing/payment-query';
import {
  paymentIntentScope,
  readPaymentIntent,
  savePaymentIntent,
} from '../payment-intent-storage';
import { hasStripeAttempt, stripeAttemptScope } from '../stripe-attempt-storage';
import type { PaymentActions, PaymentCapabilities } from '../payment-contract';
import type { StripeCapabilities } from '../stripe-contract';
import { capabilities, order } from './payment-fixtures';
import {
  cardPurchase,
  createdCheckout,
  previewData,
  stripeActions,
  stripeCapabilities,
} from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import { retryNow } from './topup-harness';

const owner = { id: '42', issuer: 'core-a' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});
function display(minimum = '1500') {
  const nowCapabilities = { ...capabilities, minAmountUsdCents: minimum };
  const now = {
    capabilities: vi.fn().mockResolvedValue({ ok: true, data: nowCapabilities }),
    create: vi
      .fn<PaymentActions['create']>()
      .mockResolvedValue({ ok: true, data: { order, reused: false } }),
  };
  const stripe = stripeActions();
  const initialNow: AuthResult<PaymentCapabilities> = { ok: true, data: nowCapabilities };
  const initialStripe: AuthResult<StripeCapabilities> = { ok: true, data: stripeCapabilities };
  function content(initial = initialNow, stripeInitial = initialStripe) {
    return (
      <ConsoleTestProvider>
        <PaymentTopupPanel
          capabilities={initial}
          actions={now}
          stripeCapabilities={stripeInitial}
          stripeActions={stripe}
          loadPreview={stripe.preview}
          scope={stripeAttemptScope(owner)}
        />
      </ConsoleTestProvider>
    );
  }
  return { ...render(content()), content, now, stripe };
}
function custom(value: string) {
  fireEvent.change(screen.getByLabelText('Amount (USD)'), { target: { value } });
}
function readyCard() {
  return waitFor(() => expect(checkoutFor('card')).toBeEnabled());
}
function start() {
  fireEvent.click(checkoutFor('card'));
}

test('one amount picker preserves raw decimals across channels and Stripe uses the server purchase quantity', async () => {
  const f = display();
  custom('20.00');
  custom('15.01');
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('15.01');
  const data = previewData({ amountUsdCents: '1501', payCurrency: 'usdttrc20' });
  if (!data.methods.stripe?.ok) throw new Error('Expected Stripe fixture');
  data.methods.stripe.data.checkoutRequest.amount = 3;
  data.methods.stripe.data.expectedCredits = '625.4321';
  f.stripe.preview.mockResolvedValue({ ok: true, data });
  f.stripe.create.mockResolvedValue({
    ok: true,
    data: createdCheckout(3, { payUsdCents: '1501', expectedCredits: '625.4321' }),
  });
  await readyCard();
  start();
  await waitFor(() => expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(3)));
  expect(await quotedCheckout('card', /\$15\.01 Expected 625\.4321 credits$/)).toBeVisible();
  expect(
    screen.queryByRole('button', { name: 'Confirm and go to payment' }),
  ).not.toBeInTheDocument();
});

test('the Core minimum enables a stablecoin order at exactly $15 and sends the quoted cents', async () => {
  const f = display();
  custom('14.99');
  expect(checkoutFor('crypto')).toHaveAccessibleDescription(/at least \$15\.00/);
  expect(checkoutFor('crypto')).toBeDisabled();
  custom('15.00');
  expect(await quotedCheckout('crypto', /\$15\.00 Before fees: 1,500 credits$/)).toBeVisible();
  expect(f.stripe.preview).toHaveBeenCalledWith({
    amountUsdCents: '1500',
    payCurrency: 'usdttrc20',
    providers: ['nowpayments'],
  });
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await waitFor(() =>
    expect(f.now.create).toHaveBeenCalledExactlyOnceWith({
      amountUsdCents: '1500',
      payCurrency: 'usdttrc20',
      feeMode: 'deduct',
      key: expect.any(String),
    }),
  );
  expect(f.stripe.create).not.toHaveBeenCalled();
});

test.each(['first submission', 'retry after timeout'] as const)(
  'a range rejection on %s lets the customer pay a new amount with a new key',
  async (attempt) => {
    const f = display();
    const popup = mockCheckoutTab();
    const scope = paymentIntentScope(owner);
    if (attempt === 'retry after timeout')
      f.now.create.mockResolvedValueOnce({ ok: false, error: { kind: 'timeout' } });
    f.now.create
      .mockResolvedValueOnce({
        ok: false,
        error: { kind: 'business', httpStatus: 400, upstreamCode: 'topup_amount_out_of_range' },
      })
      .mockResolvedValue({
        ok: true,
        data: { order: { ...order, amountUsdCents: '5000' }, reused: false },
      });
    f.now.capabilities.mockResolvedValue({
      ok: true,
      data: { ...capabilities, minAmountUsdCents: '2500' },
    });
    custom('15.00');
    expect(await quotedCheckout('crypto', /\$15\.00 Before fees: 1,500 credits$/)).toBeVisible();
    fireEvent.click(checkoutFor('crypto'));
    const network = { name: 'USDT · TRON (TRC20)' };
    fireEvent.click(screen.getByRole('button', network));
    if (attempt === 'retry after timeout') {
      fireEvent.click(await screen.findByRole('button', { name: 'Resume payment' }));
      await waitFor(() => expect(f.now.create).toHaveBeenCalledTimes(2));
      expect(f.now.create.mock.calls[1][0]).toEqual(f.now.create.mock.calls[0][0]);
    }
    expect(await screen.findByText('Enter an amount of at least $25.00')).toBeVisible();
    expect(screen.queryByRole('button', { name: 'Resume payment' })).not.toBeInTheDocument();
    expect(readPaymentIntent(scope)).toBeNull();
    const [[rejected]] = f.now.create.mock.calls;
    expect(rejected.amountUsdCents).toBe('1500');
    fireEvent.click(screen.getByRole('button', { name: '$50' }));
    fireEvent.click(checkoutFor('crypto'));
    fireEvent.click(screen.getByRole('button', network));
    await waitFor(() => expect(popup.replace).toHaveBeenCalledWith(order.checkoutUrl));
    const accepted = f.now.create.mock.lastCall?.[0];
    expect(accepted).toEqual({ ...rejected, amountUsdCents: '5000', key: expect.any(String) });
    expect(accepted?.key).not.toBe(rejected.key);
  },
);

test('a higher Core minimum immediately updates eligibility without erasing the amount', () => {
  const f = display();
  custom('15.01');
  expect(checkoutFor('crypto')).toBeEnabled();
  f.rerender(f.content({ ok: true, data: { ...capabilities, minAmountUsdCents: '2500' } }));
  expect(checkoutFor('crypto')).toBeDisabled();
  expect(screen.getByText('Enter an amount of at least $25.00')).toBeVisible();
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('15.01');
  custom('25');
  expect(checkoutFor('crypto')).toBeEnabled();
  expect(f.now.create).not.toHaveBeenCalled();
});

test.each<AuthResult<PaymentCapabilities>>([
  { ok: true, data: { ...capabilities, enabled: false } },
  { ok: false, error: { kind: 'network' } },
  { ok: false, error: { kind: 'session-changed' } },
])(
  'restoring NOW capabilities makes its networks available without creating an order: %j',
  async (invalid) => {
    const f = display();
    custom('30');
    fireEvent.click(checkoutFor('crypto'));
    expect(screen.getByRole('button', { name: 'USDC · Solana' })).toBeVisible();
    f.rerender(f.content(invalid));
    await waitFor(() =>
      expect(screen.queryByRole('button', { name: 'USDC · Solana' })).not.toBeInTheDocument(),
    );
    f.rerender(f.content({ ok: true, data: capabilities }));
    await screen.findByRole('button', { name: /Stablecoin/ });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    fireEvent.click(checkoutFor('crypto'));
    expect(await screen.findByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
    expect(f.now.create).not.toHaveBeenCalled();
  },
);

test('a late Stripe quote after new server capabilities cannot open checkout or create', async () => {
  const f = display();
  const popup = mockCheckoutTab();
  custom('20');
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe.preview>>>();
  f.stripe.preview.mockReturnValueOnce(pending.promise);
  await waitFor(() =>
    expect(f.stripe.preview).toHaveBeenCalledWith({
      amountUsdCents: '2000',
      payCurrency: 'usdttrc20',
      providers: ['stripe'],
    }),
  );
  start();
  f.rerender(f.content(undefined, { ok: true, data: { ...stripeCapabilities, minQuantity: 25 } }));
  await act(async () => {
    pending.resolve({
      ok: true,
      data: previewData({ amountUsdCents: String(20 * 100), payCurrency: 'usdttrc20' }),
    });
    await pending.promise;
  });
  expect(f.stripe.create).not.toHaveBeenCalled();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
  expect(popup.popup).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('20');
});

test.each([undefined, 'deduct', 'on_top'] as const)(
  'an unresolved NOW request keeps its original amount network key and %s fee mode while Stripe edits a new draft',
  async (feeMode) => {
    const original = {
      key: '22222222-2222-4222-8222-222222222222',
      ...(feeMode === undefined ? {} : { feeMode }),
      amountUsdCents: '2000',
      payCurrency: 'usdttrc20' as const,
    };
    savePaymentIntent(paymentIntentScope(owner), original);
    const f = display('2500');
    custom('5');
    expect(screen.getByLabelText('Amount (USD)')).toHaveValue('5');
    expect(screen.getByText(/20.00.*USDT.*TRON/)).toBeVisible();
    expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled();
    expect(screen.queryByText('Pay $5.00 · Receive 500.00 credits')).not.toBeInTheDocument();
    retryNow();
    await waitFor(() => expect(f.now.create).toHaveBeenCalledExactlyOnceWith(original));
    expect(f.stripe.create).not.toHaveBeenCalled();
  },
);

test('a NOW capability failure leaves Stripe single-click payment and the shared draft available', async () => {
  const f = display();
  custom('20.00');
  f.rerender(f.content({ ok: false, error: { kind: 'network' } }));
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  f.stripe.preview.mockResolvedValue({
    ok: true,
    data: previewData({ amountUsdCents: String(20 * 100), payCurrency: 'usdttrc20' }),
  });
  await readyCard();
  start();
  await waitFor(() => expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(20)));
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('20.00');
  expect(f.now.create).not.toHaveBeenCalled();
});

test('failed server capability reads hide unavailable methods without clearing their draft or inventing defaults', () => {
  const f = display();
  custom('20.00');
  const failed: AuthResult<never> = { ok: false, error: { kind: 'network' } };
  f.rerender(f.content(failed, failed));
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  expect(screen.getAllByRole('alert')).toHaveLength(1);
  custom('50.00');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('50.00');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(f.now.create).not.toHaveBeenCalled();
  expect(f.stripe.preview).not.toHaveBeenCalled();
});

test('the shared lock covers a confirmed create and rejects duplicate clicks or cross-channel edits', async () => {
  const f = display();
  custom('25.00');
  const payment = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe.create>>>();
  f.stripe.create.mockReturnValueOnce(payment.promise);
  const button = checkoutFor('card');
  const secondWallet = screen.getByRole('button', { name: /Alipay/ });
  await waitFor(() => expect(button).toBeEnabled());
  act(() => {
    fireEvent.click(button);
    fireEvent.click(secondWallet);
    fireEvent.click(button);
  });
  const stablecoin = screen.getByRole('button', { name: /Stablecoin/ });
  expect(stablecoin).toBeDisabled();
  expect(secondWallet).toBeDisabled();
  expect(button).toBeDisabled();
  fireEvent.click(stablecoin);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  custom('50');
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('25.00');
  expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(25));
  expect(screen.getByLabelText('Amount (USD)')).toBeDisabled();
  expect(f.now.create).not.toHaveBeenCalled();
  await act(async () => {
    payment.resolve({ ok: false, error: { kind: 'business' } });
    await payment.promise;
  });
  await readyCard();
});

test('a failed Stripe quote keeps the draft and requires a successful quote before an explicit payment', async () => {
  const f = display();
  const popup = mockCheckoutTab();
  custom('5.00');
  f.stripe.preview.mockResolvedValue({ ok: false, error: { kind: 'network' } });
  const submit = checkoutFor('card');
  await waitFor(() => expect(submit).toHaveAccessibleDescription('Preview unavailable'));
  expect(submit).toBeDisabled();
  expect(screen.getByLabelText('Amount (USD)')).toHaveValue('5.00');
  expect(popup.popup).not.toHaveBeenCalled();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
  f.stripe.preview.mockImplementation((input) =>
    Promise.resolve({ ok: true, data: previewData(input) }),
  );
  custom('');
  custom('5.00');
  await quotedCheckout('card', 'Payment amount $5.00 Expected 500 credits');
  expect(f.stripe.create).not.toHaveBeenCalled();
  await readyCard();
  start();
  await waitFor(() => expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(5)));
});
test('unmounting during a quote prevents opening a tab or creating on its late response', async () => {
  const f = display();
  const popup = mockCheckoutTab();
  custom('5');
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe.preview>>>();
  f.stripe.preview.mockReturnValueOnce(pending.promise);
  await waitFor(() => expect(f.stripe.preview).toHaveBeenCalled());
  start();
  f.unmount();
  await act(async () => {
    pending.resolve({
      ok: true,
      data: previewData({ amountUsdCents: String(5 * 100), payCurrency: 'usdttrc20' }),
    });
    await pending.promise;
  });
  expect(popup.popup).not.toHaveBeenCalled();
  expect(f.stripe.create).not.toHaveBeenCalled();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
});

test('a blocked popup following a completed quote leaves an explicit new payment available', async () => {
  const f = display();
  custom('5');
  await readyCard();
  vi.spyOn(window, 'open').mockReturnValueOnce(null);
  start();
  expect(await screen.findByRole('alert')).toHaveTextContent('payment tab could not be opened');
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
  expect(f.stripe.create).not.toHaveBeenCalled();
  await readyCard();
  start();
  await waitFor(() => expect(f.stripe.create).toHaveBeenCalledOnce());
});
