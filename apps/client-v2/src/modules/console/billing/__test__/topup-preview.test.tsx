import { checkoutFor } from './checkout-controls';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../testing/payment-query';
import { previewData, stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { capabilities, order } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import { readPaymentIntent, paymentIntentScope } from '../payment-intent-storage';

const owner = { id: '42', issuer: 'preview-core' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  vi.useFakeTimers();
  mockCheckoutTab();
});
afterEach(() => {
  vi.useRealTimers();
});
function display(api = stripeActions(), nowCapabilities = capabilities) {
  const now = { create: vi.fn(), capabilities: vi.fn() };
  const view = render(
    <ConsoleTestProvider>
      <PaymentTopupPanel
        capabilities={{ ok: true, data: nowCapabilities }}
        actions={now}
        stripeCapabilities={{ ok: true, data: stripeCapabilities }}
        stripeActions={api}
        loadPreview={api.preview}
        scope="preview-test"
      />
    </ConsoleTestProvider>,
  );
  return { ...view, api, now };
}
function amount(value: string) {
  fireEvent.click(screen.getByRole('button', { name: `$${value}` }));
}
async function preview() {
  await act(() => vi.advanceTimersByTimeAsync(200));
  await act(() => vi.advanceTimersByTimeAsync(600));
}

test('preset amount starts Stripe, WeChat and stablecoin previews without a timer delay', async () => {
  const f = display();
  amount('20');
  await act(() => Promise.resolve());
  expect(
    f.api.preview.mock.calls.map(([input]) => (input.wechat ? 'wechat' : input.providers?.[0])),
  ).toEqual(['stripe', 'nowpayments', 'wechat']);
});

test('continuous custom input waits for the final valid amount before previewing', async () => {
  const f = display();
  const input = screen.getByRole('textbox', { name: 'Amount (USD)' });
  fireEvent.change(input, { target: { value: '2' } });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  fireEvent.change(input, { target: { value: '20' } });
  await act(async () => vi.advanceTimersByTimeAsync(200));
  fireEvent.change(input, { target: { value: '200' } });
  await act(async () => vi.advanceTimersByTimeAsync(299));
  expect(f.api.preview).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  const quotedAmounts = f.api.preview.mock.calls.map(([request]) => request.amountUsdCents);
  expect(quotedAmounts).toEqual(['20000', '20000', '20000']);
});

test('editing the same canonical custom amount restarts only a pending preview delay', async () => {
  const f = display();
  const input = screen.getByRole('textbox', { name: 'Amount (USD)' });
  fireEvent.change(input, { target: { value: '25.0' } });
  await act(async () => vi.advanceTimersByTimeAsync(250));
  fireEvent.change(input, { target: { value: '25.00' } });
  await act(async () => vi.advanceTimersByTimeAsync(299));
  expect(f.api.preview).not.toHaveBeenCalled();
  await act(async () => vi.advanceTimersByTimeAsync(1));
  expect(f.api.preview).toHaveBeenCalledTimes(3);
  fireEvent.change(input, { target: { value: '025.00' } });
  await act(async () => vi.advanceTimersByTimeAsync(300));
  expect(f.api.preview).toHaveBeenCalledTimes(3);
});

test('a new top up does not start previewing or creating an order before an amount is chosen', async () => {
  const f = display();
  await preview();
  expect(screen.queryByRole('status', { name: 'Loading preview…' })).not.toBeInTheDocument();
  expect(f.api.preview).not.toHaveBeenCalled();
  expect(f.api.create).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
});

test('clearing an amount stops the Stripe loading icon and ignores the pending preview', async () => {
  const api = stripeActions();
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockReturnValueOnce(slow.promise);
  display(api);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '25' } });
  await preview();
  expect(
    within(checkoutFor('card')).getByRole('status', { name: 'Loading preview…' }),
  ).toBeVisible();
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '' },
  });
  expect(screen.queryByRole('status', { name: 'Loading preview…' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  await act(async () => {
    slow.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '2500', payCurrency: 'usdttrc20' }),
    });
    await slow.promise;
  });
  await preview();
  expect(screen.queryByRole('status', { name: 'Loading preview…' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(api.preview).toHaveBeenCalledTimes(3);
  expect(api.create).not.toHaveBeenCalled();
});

test('a NOWPayments minimum-amount rejection does not show an error for a valid USD 10 Stripe preview', async () => {
  const api = stripeActions();
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    data.methods.nowpayments = {
      ok: false,
      error: { kind: 'business', httpStatus: 400, upstreamCode: 'invalid_amount' },
    };
    return Promise.resolve({ ok: true, data });
  });
  display(api, { ...capabilities, minAmountUsdCents: '1500' });
  amount('10');
  await preview();
  expect(checkoutFor('crypto')).toBeDisabled();
  expect(checkoutFor('card')).toHaveAccessibleDescription(/\$10\.00 Expected 1,000 credits$/);
  expect(checkoutFor('card')).toBeEnabled();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

function network() {
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
}

test('one amount selection shows the pending and quoted USD amount inline for each payment method', async () => {
  const api = stripeActions();
  const stripeRead = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  const stablecoinRead = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockImplementation((input) => {
    if (input.wechat) return Promise.resolve({ ok: true, data: previewData(input) });
    return input.providers?.includes('stripe') ? stripeRead.promise : stablecoinRead.promise;
  });
  const f = display(api);
  amount('20');
  await preview();
  const loading = { name: 'Loading preview…' };
  for (const provider of ['crypto', 'card'] as const) {
    const row = checkoutFor(provider);
    expect(within(row).getByRole('status', loading)).toBeVisible();
    expect(row).toHaveAttribute('aria-busy', 'true');
    expect(row).not.toHaveAccessibleDescription(/\$20\.00/);
  }
  expect(document.body).not.toHaveTextContent(loading.name);
  const quote = previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' });
  if (!quote.methods.stripe?.ok) throw new Error('Expected a valid card quote');
  quote.methods.stripe.data.promotionCodesEnabled = true;
  quote.methods.stripe.data.discountReason = 'checkout_promotion_only';
  await act(async () => {
    stripeRead.resolve({ ok: true, data: quote });
    await stripeRead.promise;
  });
  await preview();
  const card = checkoutFor('card');
  expect(card).toHaveTextContent('$20.00');
  expect(card).toHaveAccessibleDescription(/\$20\.00 Expected 2,000 credits$/);
  expect(within(card).queryByRole('status', loading)).not.toBeInTheDocument();
  expect(screen.getByText(/promotion codes are applied at checkout/i)).toBeVisible();
  const crypto = checkoutFor('crypto');
  expect(within(crypto).getByRole('status', loading)).toBeVisible();
  expect(crypto).not.toHaveAccessibleDescription(/\$20\.00/);
  await act(async () => {
    stablecoinRead.resolve({ ok: true, data: quote });
    await stablecoinRead.promise;
  });
  await preview();
  expect(crypto).toHaveTextContent('$20.00');
  expect(crypto).toHaveAccessibleDescription(/\$20\.00 Before fees: 2,000 credits$/);
  expect(screen.queryByRole('status', loading)).not.toBeInTheDocument();
  expect(screen.queryByText(/principal .*expected/i)).not.toBeInTheDocument();
  expect(screen.getByText(/promotion codes are applied at checkout/i)).toBeVisible();
  expect(screen.getByText(/fees and net credits are not yet known/i)).toBeVisible();
  expect(f.api.create).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
});

test('returning to a previous amount invalidates its old Stripe preview and fetches current quotes for all channels again', async () => {
  const f = display();
  amount('20');
  await preview();
  amount('50');
  amount('20');
  expect(checkoutFor('card')).not.toHaveAccessibleDescription(/\$20\.00 Expected 2,000 credits$/);
  expect(
    within(checkoutFor('card')).getByRole('status', { name: 'Loading preview…' }),
  ).toBeVisible();
  await preview();
  expect(
    f.api.preview.mock.calls.map(([input]) => [
      input.amountUsdCents,
      input.wechat ? 'wechat' : input.providers?.[0],
    ]),
  ).toEqual([
    ['2000', 'stripe'],
    ['2000', 'nowpayments'],
    ['2000', 'wechat'],
    ['5000', 'stripe'],
    ['5000', 'nowpayments'],
    ['5000', 'wechat'],
    ['2000', 'stripe'],
    ['2000', 'nowpayments'],
    ['2000', 'wechat'],
  ]);
});

test('a previously submitted quote never reappears while preparing a new payment for a revisited amount', async () => {
  const f = display();
  amount('20');
  await preview();
  await act(async () => {
    fireEvent.click(checkoutFor('card'));
    await Promise.resolve();
  });
  expect(f.api.create).toHaveBeenCalledOnce();
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof f.api.preview>>>();
  f.api.preview.mockReturnValue(slow.promise);
  amount('50');
  amount('20');
  await act(async () => {
    fireEvent.click(checkoutFor('card'));
    await Promise.resolve();
  });
  expect(checkoutFor('card')).not.toHaveAccessibleDescription(/\$20\.00 Expected 2,000 credits$/);
  f.unmount();
  await act(async () => {
    slow.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' }),
    });
    await slow.promise;
  });
  expect(f.api.create).toHaveBeenCalledOnce();
});

test('a failed network quote identifies the network and permits checkout on another network', async () => {
  const f = display();
  amount('20');
  await preview();
  f.api.preview.mockImplementation((input) =>
    input.payCurrency === 'usdcsol'
      ? Promise.reject(new Error('network offline'))
      : Promise.resolve({ ok: true, data: previewData(input) }),
  );

  network();
  await preview();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(f.api.preview).toHaveBeenCalledWith({
    amountUsdCents: '2000',
    payCurrency: 'usdcsol',
    providers: ['nowpayments'],
  });
  expect(checkoutFor('card')).toHaveAccessibleDescription(/\$20\.00 Expected 2,000 credits$/);
  expect(screen.getByText('Unable to connect. Check your connection and try again.')).toBeVisible();
  expect(screen.getByText('USDC · Solana')).toBeVisible();
  expect(document.querySelector('[data-slot="toast"]')).not.toBeInTheDocument();
  expect(f.now.create).not.toHaveBeenCalled();
  fireEvent.click(checkoutFor('crypto'));
  const dialog = screen.getByRole('dialog', { name: 'Choose currency and network' });
  f.now.create.mockResolvedValueOnce({ ok: true, data: { order, reused: false } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await preview();
  expect(f.now.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({ amountUsdCents: '2000', payCurrency: 'usdttrc20' }),
  );
});

test('returning to a prior amount does not restore an obsolete network quote error', async () => {
  const f = display();
  amount('20');
  await preview();
  f.api.preview.mockImplementation((input) =>
    input.payCurrency === 'usdcsol'
      ? Promise.reject(new Error('network offline'))
      : Promise.resolve({ ok: true, data: previewData(input) }),
  );
  network();
  await preview();
  const offline = 'Unable to connect. Check your connection and try again.';
  expect(screen.getByText(offline)).toBeVisible();
  amount('50');
  amount('20');
  expect(screen.queryByText(offline)).not.toBeInTheDocument();
});

test('the network picker cannot reopen and change currency while a non-default quote is pending', async () => {
  const f = display();
  amount('20');
  await preview();
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof f.api.preview>>>();
  f.api.preview.mockReturnValue(slow.promise);
  f.now.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  network();
  await preview();
  expect(checkoutFor('crypto')).toBeDisabled();
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(f.now.create).not.toHaveBeenCalled();
  await act(async () => {
    slow.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '2000', payCurrency: 'usdcsol' }),
    });
    await slow.promise;
  });
  expect(f.now.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      amountUsdCents: '2000',
      payCurrency: 'usdcsol',
    }),
  );
  expect(f.api.create).not.toHaveBeenCalled();
});

test('a delayed amount preview cannot replace the newer selection or create an order after unmount', async () => {
  const f = display();
  const slow = Promise.withResolvers<Awaited<ReturnType<typeof f.api.preview>>>();
  f.api.preview.mockReturnValueOnce(slow.promise);
  amount('20');
  await preview();
  amount('50');
  await preview();
  await act(async () => {
    slow.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' }),
    });
    await slow.promise;
  });
  expect(checkoutFor('card')).toHaveAccessibleDescription(/\$50\.00 Expected 5,000 credits$/);
  amount('100');
  const calls = f.api.preview.mock.calls.length;
  f.unmount();
  await preview();
  expect(f.api.preview).toHaveBeenCalledTimes(calls);
  expect(f.api.create).not.toHaveBeenCalled();
});

test('the backend default fee mode is preserved in checkout parameters and same-key retries', async () => {
  const api = stripeActions();
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    if (!data.methods.nowpayments?.ok) throw new Error('Expected NOWPayments preview');
    data.methods.nowpayments.data.feeMode = 'on_top';
    data.methods.nowpayments.data.creditBasis = 'purchased_quota';
    data.methods.nowpayments.data.checkoutRequest.fee_mode = 'on_top';
    return Promise.resolve({ ok: true, data });
  });
  const f = display(api);
  f.now.create.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  amount('20');
  await preview();
  expect(checkoutFor('crypto')).toHaveAccessibleDescription(/\$20\.00 Expected 2,000 credits$/);
  fireEvent.click(checkoutFor('crypto'));
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
    await Promise.resolve();
  });
  const [[original]] = f.now.create.mock.calls;
  expect(original).toEqual({
    key: expect.any(String),
    amountUsdCents: '2000',
    payCurrency: 'usdttrc20',
    feeMode: 'on_top',
  });
  expect(readPaymentIntent(paymentIntentScope(owner))).toEqual(original);
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
    await Promise.resolve();
  });
  expect(f.now.create.mock.calls[1][0]).toEqual(original);
});
