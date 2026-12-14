import { checkoutFor } from './checkout-controls';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../testing/payment-query';
import { previewData, stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { capabilities } from './payment-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'preview-core' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

function display(api = stripeActions(), paymentOptions = capabilities.paymentOptions) {
  const now = { create: vi.fn(), capabilities: vi.fn() };
  render(
    <ConsoleTestProvider>
      <PaymentTopupPanel
        capabilities={{ ok: true, data: { ...capabilities, paymentOptions } }}
        actions={now}
        stripeCapabilities={{ ok: true, data: stripeCapabilities }}
        stripeActions={api}
        loadPreview={api.preview}
        scope="preview-feedback"
      />
    </ConsoleTestProvider>,
  );
  return { api, now };
}
async function preview() {
  await act(async () => vi.advanceTimersByTimeAsync(800));
}

test.each(['network', 'forbidden'] as const)(
  'a payment preview %s failure is shown alongside the other methods or replaces them if access is denied',
  async (kind) => {
    const api = stripeActions();
    const data = previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' });
    data.methods.nowpayments = { ok: false, error: { kind } };
    api.preview.mockImplementation((input) =>
      Promise.resolve({ ok: true, data: input.wechat ? previewData(input) : data }),
    );
    const f = display(api);
    fireEvent.click(screen.getByRole('button', { name: '$20' }));
    await preview();
    if (kind === 'forbidden') {
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Payment access was denied. Contact support.',
      );
      expect(f.api.create).not.toHaveBeenCalled();
      expect(f.now.create).not.toHaveBeenCalled();
      return;
    }
    const now = screen;
    expect(now.getByText('Unable to connect. Check your connection and try again.')).toBeVisible();
    expect(now.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
    expect(document.querySelector('[data-slot="toast"]')).not.toBeInTheDocument();
    expect(f.api.create).not.toHaveBeenCalled();
    expect(f.now.create).not.toHaveBeenCalled();
  },
);

test('a shared payment preview failure shows each method separately without a retry action', async () => {
  const api = stripeActions();
  api.preview.mockResolvedValue({ ok: false, error: { kind: 'network' } });
  display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await preview();
  const stripe = checkoutFor('card');
  expect(stripe).toHaveAccessibleDescription('Preview unavailable');
  const now = screen;
  const amountField = screen.getByRole('textbox', { name: 'Amount (USD)' }).parentElement;
  if (!amountField) throw new Error('Missing amount field');
  expect(within(amountField).getByRole('status')).toHaveTextContent(
    'Unable to connect. Check your connection and try again.',
  );
  expect(now.getByText('Unable to connect. Check your connection and try again.')).toBeVisible();
  expect(document.querySelector('[data-slot="toast"]')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  expect(api.preview).toHaveBeenCalledTimes(3);
  const failedCalls = api.preview.mock.calls.length;
  api.preview.mockImplementation((input) =>
    Promise.resolve({ ok: true, data: previewData(input) }),
  );
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  await preview();
  expect(checkoutFor('card')).toHaveAccessibleDescription(/\$50\.00 Expected 5,000 credits$/);
  expect(checkoutFor('crypto')).toHaveAccessibleDescription(/\$50\.00 Before fees: 5,000 credits$/);
  expect(api.preview).toHaveBeenCalledTimes(failedCalls + 3);
  expect(api.preview).toHaveBeenCalledWith({
    amountUsdCents: '5000',
    payCurrency: 'usdttrc20',
    providers: ['nowpayments'],
  });
  expect(
    now.queryByText('Unable to connect. Check your connection and try again.'),
  ).not.toBeInTheDocument();
});

test.each([
  ['only the default network', ['usdttrc20']],
  ['an alternate network', ['usdttrc20', 'usdcsol']],
] as const)(
  'a rejected default network leaves crypto available only with an alternative (%s)',
  async (_, currencies) => {
    const api = stripeActions();
    const data = previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' });
    data.methods.nowpayments = {
      ok: false,
      error: { kind: 'business', httpStatus: 400, upstreamCode: 'invalid_amount' },
    };
    api.preview.mockImplementation((input) =>
      Promise.resolve({ ok: true, data: input.wechat ? previewData(input) : data }),
    );
    const options = capabilities.paymentOptions.filter((option) =>
      currencies.some((currency) => currency === option.payCurrency),
    );
    const { now } = display(api, options);
    fireEvent.click(screen.getByRole('button', { name: '$20' }));
    await preview();
    const crypto = checkoutFor('crypto');
    const group = screen;
    expect(group.getByRole('status')).toHaveTextContent(/amount/i);
    if (currencies.length === 1) {
      expect(crypto).toBeDisabled();
      expect(crypto).toHaveAccessibleDescription('Preview unavailable');
      fireEvent.click(crypto);
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    } else {
      expect(crypto).toBeEnabled();
      fireEvent.click(crypto);
      const dialog = within(screen.getByRole('dialog'));
      expect(dialog.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeDisabled();
      expect(dialog.getByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
    }
    expect(now.create).not.toHaveBeenCalled();
    expect(api.create).not.toHaveBeenCalled();
  },
);

test('a changed Stripe preview is retried once without starting a payment or refreshing crypto', async () => {
  const api = stripeActions();
  let first = true;
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    if (first && input.providers?.includes('stripe') && !input.wechat) {
      first = false;
      data.methods.stripe = {
        ok: false,
        error: { kind: 'business', httpStatus: 409, upstreamCode: 'preview_changed' },
      };
    }
    return Promise.resolve({ ok: true, data });
  });
  const f = display(api);
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  await preview();
  const card = checkoutFor('card');
  expect(
    api.preview.mock.calls.filter(
      ([input]) => input.providers?.includes('stripe') && !input.wechat,
    ),
  ).toHaveLength(2);
  expect(
    api.preview.mock.calls.filter(([input]) => input.providers?.includes('nowpayments')),
  ).toHaveLength(1);
  expect(screen.queryByRole('button', { name: 'Refresh' })).not.toBeInTheDocument();
  expect(card).toBeEnabled();
  expect(card).toHaveAccessibleDescription(/\$20\.00/);
  expect(api.create).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
});
