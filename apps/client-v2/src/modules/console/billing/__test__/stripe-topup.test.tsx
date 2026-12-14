import { setTimeout as delay } from 'node:timers/promises';
import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { display, owner, checkoutButton, quantity, readyCheckout } from './billing-page-harness';
import type { StripeActions } from '../stripe-contract';
import { stripeAttemptScope, hasStripeAttempt, saveStripeAttempt } from '../stripe-attempt-storage';
import {
  paymentIntentScope,
  readPaymentIntent,
  savePaymentIntent,
} from '../payment-intent-storage';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  cardPurchase,
  previewData,
  stripeActions,
  stripeCapabilities,
  stripeCheckout,
  createdCheckout,
} from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  owner.id = '42';
  owner.issuer = 'core-a';
});
async function start() {
  await readyCheckout();
  fireEvent.click(checkoutButton());
  await act(() => delay(0));
}
function expectNoHistoryReads() {
  const paths = vi.mocked(globalThis.fetch).mock.calls.map(([input]) => {
    const url = input instanceof Request ? input.url : input.toString();
    return new URL(url, 'https://oneaster.test').pathname;
  });
  expect(paths).not.toContain('/api/console/billing/orders');
}

test('a completed Stripe launch keeps checkout usable without an unknown result', async () => {
  const f = display();
  quantity();
  await start();
  await readyCheckout();
  expect(screen.queryByText('Result pending. Refresh later.')).not.toBeInTheDocument();
  quantity('6');
  f.api.preview.mockResolvedValue({
    ok: true,
    data: previewData({ amountUsdCents: String(6 * 100), payCurrency: 'usdttrc20' }),
  });
  await start();
  expect(f.api.create.mock.calls).toEqual([[cardPurchase(5)], [cardPurchase(6)]]);
});

test('a stored Stripe attempt never replays payment and one explicit card checkout creates the new draft', async () => {
  saveStripeAttempt(stripeAttemptScope(owner), true);
  const f = display();
  expectNoHistoryReads();
  expect(f.api.create).not.toHaveBeenCalled();
  quantity();
  await readyCheckout();
  expect(
    f.api.preview.mock.calls.filter(
      ([input]) =>
        input.amountUsdCents === '500' && input.providers?.includes('stripe') && !input.wechat,
    ),
  ).toEqual([[{ amountUsdCents: '500', payCurrency: 'usdttrc20', providers: ['stripe'] }]]);
  await start();
  expect(f.api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(5));
});

test('an unknown processing fee is never presented as free', async () => {
  display();
  quantity();
  await readyCheckout();
  expect(checkoutButton()).not.toHaveTextContent('$0.00');
});

test('the stablecoin quote identifies gross credits and unknown settlement fees alongside the card quote', async () => {
  display();
  quantity();
  await readyCheckout();
  expect(checkoutButton()).toHaveAccessibleDescription('Payment amount $5.00 Expected 500 credits');
  expect(
    await screen.findByText(
      'Fees and net credits are not yet known. Credits are based on the actual net settlement.',
    ),
  ).toBeVisible();
  const crypto = screen.getByRole('button', { name: /Stablecoin/ });
  expect(crypto).toHaveAccessibleDescription('Payment amount $5.00 Before fees: 500 credits');
  expect(crypto).not.toHaveTextContent('$0.00');
});

test('a card-only amount limit does not block an eligible stablecoin network', async () => {
  const api = stripeActions();
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    data.methods.stripe = {
      ok: false,
      error: {
        kind: 'business',
        httpStatus: 400,
        upstreamCode: 'topup_amount_out_of_range',
        previewAmountLimits: { provider: 'stripe', minimum: '100', maximum: '3000', step: '100' },
      },
    };
    return Promise.resolve({ ok: true, data });
  });
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  expect(await screen.findByText('Enter an amount of $30.00 or less')).toBeVisible();
  expect(checkoutButton()).toBeDisabled();
  const crypto = screen.getByRole('button', { name: /Stablecoin/i });
  expect(crypto).toBeEnabled();
  fireEvent.click(crypto);
  expect(await screen.findByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
  expect(api.create).not.toHaveBeenCalled();
});

test.each(['', '0', '-1', '1e2'])(
  'Stripe quantity %s hides checkout and cannot create an order',
  (value) => {
    const f = display();
    quantity(value);
    expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
    expect(f.api.create).not.toHaveBeenCalled();
  },
);

test.each([1, 10000])('Stripe accepts the integer boundary %s', async (value) => {
  const api = stripeActions();
  api.preview.mockResolvedValue({
    ok: true,
    data: previewData({ amountUsdCents: String(value * 100), payCurrency: 'usdttrc20' }),
  });
  display(api);
  quantity(String(value));
  await readyCheckout();
  expect(
    api.preview.mock.calls.filter(
      ([input]) =>
        input.amountUsdCents === String(value * 100) &&
        input.providers?.includes('stripe') &&
        !input.wechat,
    ),
  ).toEqual([
    [{ amountUsdCents: String(value * 100), payCurrency: 'usdttrc20', providers: ['stripe'] }],
  ]);
  await start();
  expect(api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(value));
});

test('Stripe enforces independently disabled capabilities while preserving crypto', () => {
  display(stripeActions(), {
    ok: true,
    data: { enabled: false, minQuantity: 3, maxQuantity: 10000 },
  });
  quantity('25');
  expect(screen.queryByRole('button', { name: /Visa/i })).not.toBeInTheDocument();
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeEnabled();
  expect(screen.getByRole('button', { name: /Stablecoin/i })).toBeEnabled();
});

test('Stripe purchase validity comes from the preview instead of converting its quantity minimum into USD', async () => {
  const api = stripeActions();
  api.preview.mockResolvedValue({
    ok: false,
    error: { kind: 'business', httpStatus: 400, message: 'Amount cannot purchase whole units' },
  });
  display(api, { ok: true, data: { enabled: true, minQuantity: 3, maxQuantity: 10000 } });
  quantity('2.50');
  expect(await screen.findByText('Amount cannot purchase whole units')).toBeVisible();
  expect(checkoutButton()).toBeDisabled();
  expect(api.create).not.toHaveBeenCalled();
});

test('Stripe capability errors recover from server capabilities without removing NOWPayments', () => {
  const f = display(stripeActions(), { ok: false, error: { kind: 'network' } });
  expect(screen.getByRole('alert')).toHaveTextContent('This payment method could not be loaded');
  expect(screen.queryByRole('button', { name: /Visa/i })).not.toBeInTheDocument();
  f.rerender(f.content({ ok: true, data: stripeCapabilities }));
  quantity('5');
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeEnabled();
  expect(f.now.capabilities).not.toHaveBeenCalled();
});

test('changing the amount before confirming a delayed Stripe quote only permits the newer purchase', async () => {
  const api = stripeActions();
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockImplementation((input) => {
    if (input.amountUsdCents === '500') return slow.promise;
    return Promise.resolve({ ok: true, data: previewData(input) });
  });
  display(api);
  quantity('5');
  const button = checkoutButton();
  await waitFor(() =>
    expect(api.preview).toHaveBeenCalledWith({
      amountUsdCents: '500',
      payCurrency: 'usdttrc20',
      providers: ['stripe'],
    }),
  );
  expect(button).toBeDisabled();
  fireEvent.click(button);
  quantity('6');
  await waitFor(() => expect(button).toBeEnabled());
  await act(async () => {
    slow.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '500', payCurrency: 'usdttrc20' }),
    });
    await slow.promise;
  });
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(button);
  await waitFor(() => expect(api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(6)));
});

test('one payment click uses the actual server quote and saves one minimal attempt before one checkout', async () => {
  const api = stripeActions();
  const slow = Promise.withResolvers<Awaited<ReturnType<StripeActions['create']>>>();
  const scope = stripeAttemptScope(owner);
  const popup = mockCheckoutTab();
  api.create.mockImplementation(() => {
    expect(hasStripeAttempt(scope)).toBe(true);
    return slow.promise;
  });
  display(api);
  quantity();
  await start();
  expect(api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(5));
  expect(screen.getByRole('button', { name: /Stablecoin/i })).toBeDisabled();
  const cta = checkoutButton();
  expect(cta).toBeDisabled();
  expect(cta).toHaveAttribute('aria-busy', 'true');
  expect(popup.tab.opener).toBeNull();
  await act(async () => {
    slow.resolve({ ok: true, data: createdCheckout(5) });
    await slow.promise;
  });
  expect(popup.replace).toHaveBeenCalledExactlyOnceWith(stripeCheckout);
  expect(popup.tab.sessionStorage.getItem(scope)).toBe(sessionStorage.getItem(scope));
  expect(JSON.parse(sessionStorage.getItem(scope) ?? 'null')).toEqual({
    attempted: true,
    tradeNo: createdCheckout(5).tradeNo,
    quote: { payUsdCents: '500', expectedCredits: '500.0000' },
  });
  expect(sessionStorage.getItem(scope)).not.toMatch(/checkout|quantity|amount|key|token/i);
  expect(screen.queryByText('Credited')).not.toBeInTheDocument();
});

test('a blocked popup prevents Stripe create and does not save an attempt', async () => {
  const f = display();
  quantity();
  vi.spyOn(window, 'open').mockReturnValue(null);
  await start();
  expect(f.api.create).not.toHaveBeenCalled();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(false);
  expect(screen.getByRole('alert')).toHaveTextContent('payment tab could not be opened');
});

test('storage failure closes the reserved tab and prevents a non-idempotent create', async () => {
  const f = display();
  quantity();
  const popup = mockCheckoutTab();
  vi.spyOn(window, 'sessionStorage', 'get').mockImplementation(() => {
    throw new Error('blocked');
  });
  await start();
  expect(await screen.findByText(/cannot save your payment request/)).toBeVisible();
  expect(f.api.create).not.toHaveBeenCalled();
  await waitFor(() => expect(popup.close).toHaveBeenCalled());
});

test('unmount closes the unneeded tab and late Stripe success cannot navigate', async () => {
  const api = stripeActions();
  const slow = Promise.withResolvers<Awaited<ReturnType<StripeActions['create']>>>();
  api.create.mockReturnValue(slow.promise);
  const popup = mockCheckoutTab();
  const f = display(api);
  quantity();
  await start();
  f.unmount();
  expect(popup.close).toHaveBeenCalled();
  await act(async () => {
    slow.resolve({ ok: true, data: createdCheckout(5) });
    await slow.promise;
  });
  expect(popup.replace).not.toHaveBeenCalled();
  expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(true);
});

test('NOWPayments unresolved intent remains intact across explicit Stripe payments', async () => {
  const original = {
    key: 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa',
    amountUsdCents: '501',
    payCurrency: 'usdttrc20' as const,
  };
  const nowScope = paymentIntentScope(owner);
  savePaymentIntent(nowScope, original);
  saveStripeAttempt(stripeAttemptScope(owner), true);
  display();
  expect(readPaymentIntent(nowScope)).toEqual(original);
  quantity();
  mockCheckoutTab();
  await start();
  await readyCheckout();
  expect(readPaymentIntent(nowScope)).toEqual(original);
});

test('return focus refreshes the real wallet without replaying payment or claiming an order was credited', async () => {
  saveStripeAttempt(stripeAttemptScope(owner), true);
  const f = display();
  expect(screen.queryByText('Credited')).not.toBeInTheDocument();
  expect(f.loadWallet).not.toHaveBeenCalled();
  fireEvent(window, new Event('focus'));
  await waitFor(() =>
    expect(screen.getByText('Balance').parentElement).toHaveTextContent('250.0000 Credits'),
  );
  expect(f.loadWallet).toHaveBeenCalledOnce();
  expect(f.api.create).not.toHaveBeenCalled();
});

test('keyboard input starts Stripe once without a second confirmation or network dialog', async () => {
  const user = userEvent.setup();
  const f = display();
  mockCheckoutTab();
  const input = screen.getByRole('textbox', { name: 'Amount (USD)' });
  await user.clear(input);
  await user.type(input, '5');
  await user.keyboard('{Enter}');
  expect(f.api.create).not.toHaveBeenCalled();
  await readyCheckout();
  const cta = checkoutButton();
  cta.focus();
  expect(cta).toHaveFocus();
  await user.keyboard('{Enter}');
  await waitFor(() => expect(f.api.create).toHaveBeenCalledOnce());
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
