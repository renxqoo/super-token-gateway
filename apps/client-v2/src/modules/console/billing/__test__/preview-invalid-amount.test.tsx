import { checkoutFor } from './checkout-controls';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { onlineManager } from '@tanstack/react-query';
import { ConsoleTestProvider, testMessages } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../testing/payment-query';
import { capabilities } from './payment-fixtures';
import { previewData, stripeActions, stripeCapabilities } from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  onlineManager.setOnline(true);
  vi.useRealTimers();
});
function display(
  value = '20.05',
  options: {
    nowCapabilities?: typeof capabilities;
    message?: string;
    code?: string;
    limits?: { provider: 'stripe' | 'nowpayments'; minimum: string; maximum: string; step: string };
    cryptoRejection?: boolean;
    blur?: boolean;
  } = {},
) {
  const api = stripeActions();
  api.preview.mockImplementation((input) => {
    const data = previewData(input);
    data.methods.stripe = {
      ok: false,
      error: {
        kind: 'business',
        httpStatus: options.code === 'topup_capacity_exceeded' ? 422 : 400,
        upstreamCode: options.code ?? 'invalid_amount',
        ...(options.limits ? { previewAmountLimits: options.limits } : {}),
        message: options.message,
      },
    };
    if (options.cryptoRejection)
      data.methods.nowpayments = {
        ok: false,
        error: {
          kind: 'business',
          httpStatus: 400,
          upstreamCode: 'topup_amount_out_of_range',
          message: 'Outside the range for this network',
        },
      };
    return Promise.resolve({ ok: true, data });
  });
  const nowCapabilities = { ok: true as const, data: options.nowCapabilities ?? capabilities };
  const panel = (stripe: typeof stripeCapabilities) => (
    <ConsoleTestProvider>
      <PaymentTopupPanel
        capabilities={nowCapabilities}
        actions={{ create: vi.fn(), capabilities: vi.fn() }}
        stripeCapabilities={{ ok: true, data: stripe }}
        stripeActions={api}
        loadPreview={api.preview}
        scope="invalid-preview"
      />
    </ConsoleTestProvider>
  );
  const view = render(panel(stripeCapabilities));
  const input = screen.getByRole('textbox', { name: 'Amount (USD)' });
  fireEvent.change(input, { target: { value } });
  if (options.blur !== false) fireEvent.blur(input);
  return {
    api,
    input,
    updateStripe: (replacement: typeof stripeCapabilities) => view.rerender(panel(replacement)),
  };
}
async function complete() {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(300);
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(800);
  });
}
test('USD 0.01 disables WeChat and shows the minimum only under the input', async () => {
  const { api, input } = display('0.01', {
    code: 'topup_amount_out_of_range',
    message: 'Single top-up must be between US$1 and US$10,000.',
    limits: { provider: 'stripe', minimum: '100', maximum: '1000000', step: '100' },
  });
  await complete();
  const wechat = checkoutFor('wechat');
  expect(wechat).toBeDisabled();
  fireEvent.click(wechat);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(paymentHeader().queryByRole('alert')).not.toBeInTheDocument();
  const inputMessage = document.getElementById(input.getAttribute('aria-describedby') ?? '');
  expect(input.parentElement).toContainElement(inputMessage);
  expect(inputMessage).toHaveTextContent('Enter an amount of at least $1.00');
  expect(screen.getAllByText('Enter an amount of at least $1.00')).toHaveLength(1);
  expect(input).toHaveAccessibleDescription('Enter an amount of at least $1.00');
  expect(screen.queryByText('Step: $1.00')).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: /^Refresh$/ })).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test('USD 1.22 rejected by the Stripe price rule only shows the common amount error under the input', async () => {
  const { api, input } = display('1.22', {
    code: 'topup_amount_step_invalid',
    message: '充值金额须为 US$1.00 的整数倍。',
    limits: { provider: 'stripe', minimum: '100', maximum: '1000000', step: '100' },
  });
  await complete();
  const message = 'Review the amount and try the original request again.';
  expect(paymentHeader().queryByRole('alert')).not.toBeInTheDocument();
  const inputMessage = document.getElementById(input.getAttribute('aria-describedby') ?? '');
  expect(input.parentElement).toContainElement(inputMessage);
  expect(inputMessage).toHaveTextContent(message);
  expect(screen.queryByText(/Step:|decimal places/)).not.toBeInTheDocument();
  expect(checkoutFor('wechat')).toBeDisabled();
  expect(api.create).not.toHaveBeenCalled();
});

test('an amount above the card limit shows the upper limit without a provider prefix', async () => {
  display('50.00', {
    code: 'topup_amount_out_of_range',
    limits: { provider: 'stripe', minimum: '100', maximum: '3000', step: '100' },
  });
  await complete();
  expect(amountFeedback().getByRole('alert').textContent).toBe('Enter an amount of $30.00 or less');
  expect(checkoutFor('crypto')).toBeEnabled();
});
test('Stripe invalid_amount explains its rejection but preserves an amount usable for another method', async () => {
  const f = display();
  await complete();
  expect(amountFeedback().getByRole('alert')).toHaveTextContent(
    'Review the amount and try the original request again.',
  );
  expect(f.input).toHaveAttribute('aria-invalid', 'false');
  expect(f.input).toHaveValue('20.05');
  expect(checkoutFor('crypto')).toBeEnabled();
  expect(checkoutFor('card')).not.toHaveAccessibleDescription(/\$20\.05$/);
  expect(
    screen.getByRole('button', {
      name: /Visa/,
      description: 'Preview unavailable',
    }),
  ).toBeDisabled();
  expect(f.api.create).not.toHaveBeenCalled();
});
test('an amount unsupported by any method has one localized header error linked to the input', async () => {
  const f = display('14.99', {
    nowCapabilities: { ...capabilities, minAmountUsdCents: '1500' },
    message: 'Amount is below the current Stripe minimum',
    blur: false,
  });
  await complete();
  expect(f.input).toHaveAttribute('aria-invalid', 'true');
  expect(amountFeedback().getByRole('alert')).toHaveTextContent(
    'Review the amount and try the original request again.',
  );
  expect(f.input).toHaveAccessibleDescription(
    'Review the amount and try the original request again.',
  );
});
test.each([
  ['topup_amount_invalid', '充值金额不符合当前 Stripe 单价或充值范围。'],
  ['topup_amount_out_of_range', '单笔充值金额须在 US$23.00 至 US$1,173.00 之间。'],
  ['topup_amount_step_invalid', '充值金额须为 US$2.75 的整数倍。'],
  ['topup_capacity_exceeded', '充值后的钱包额度超过允许上限，请减少充值金额。'],
])(
  '%s links the localized header error to the amount input when Stripe is the sole option',
  async (code, message) => {
    const { input } = display('14.99', {
      nowCapabilities: { ...capabilities, enabled: false },
      code,
      message,
      blur: false,
    });
    await complete();
    expect(input).toHaveAttribute('aria-invalid', 'true');
    expect(input).toHaveAccessibleDescription(
      'Review the amount and try the original request again.',
    );
    expect(screen.queryByText(message)).not.toBeInTheDocument();
  },
);

test.each(['stripe', 'nowpayments'] as const)(
  'a Stripe price rule rejection shows the common amount error and keeps crypto usable (limits provider %s)',
  async (provider) => {
    const { input } = display('20.05', {
      code: 'topup_amount_step_invalid',
      message: '充值金额须为 US$2.75 的整数倍。',
      limits: { provider, minimum: '825', maximum: '27500', step: '275' },
    });
    await complete();
    expect(amountFeedback().getByRole('alert')).toHaveTextContent(
      'Review the amount and try the original request again.',
    );
    expect(screen.queryByText(/\$8\.25.*\$275\.00/)).not.toBeInTheDocument();
    expect(input).toHaveAttribute('aria-invalid', 'false');
    expect(checkoutFor('crypto')).toBeEnabled();
  },
);

test.each([1, 2])(
  'a rejected crypto quote on the default network leaves the amount valid if an alternate network is available (%i offered)',
  async (networks) => {
    const { input } = display('20.05', {
      code: 'topup_amount_step_invalid',
      message: 'Stripe requires a whole-dollar amount',
      nowCapabilities: {
        ...capabilities,
        paymentOptions: capabilities.paymentOptions.slice(0, networks),
      },
      cryptoRejection: true,
    });
    await complete();
    expect(input).toHaveAttribute('aria-invalid', String(networks === 1));
    const crypto = checkoutFor('crypto');
    if (networks === 1) expect(crypto).toBeDisabled();
    else expect(crypto).toBeEnabled();
  },
);

test('below-minimum custom amount shows the NOWPayments limit without an unavailable preview or request', async () => {
  const f = display('14.99', {
    nowCapabilities: { ...capabilities, minAmountUsdCents: '1500' },
  });
  await complete();
  expect(checkoutFor('crypto')).toBeDisabled();
  expect(checkoutFor('crypto')).toHaveAccessibleDescription('Enter an amount of at least $15.00');
  expect(f.api.preview.mock.calls.some(([input]) => input.providers?.includes('nowpayments'))).toBe(
    false,
  );
});
test('offline-paused previews show the existing network state without an infinite loading spinner', async () => {
  onlineManager.setOnline(false);
  const f = display();
  await complete();
  expect(screen.queryByRole('status', { name: 'Loading preview…' })).not.toBeInTheDocument();
  expect(amountFeedback().getByRole('status')).toHaveTextContent(
    testMessages.en.auth.errors.network,
  );
  expect(f.api.preview).not.toHaveBeenCalled();
  expect(
    screen.getByRole('button', {
      name: /Visa/,
      description: 'Preview unavailable',
    }),
  ).toBeDisabled();
});

test.each([
  ['6.00', 'Enter an amount of at least $9.00'],
  ['303.00', 'Enter an amount of $300.00 or less'],
  ['20.00', 'Review the amount and try the original request again.'],
])(
  'a %s draft (%s) uses the last Stripe limits until a live quote accepts the new amount',
  async (amount, feedback) => {
    const { api, input } = display('20.05', {
      code: 'topup_amount_out_of_range',
      message: 'Review the amount',
      limits: { provider: 'stripe', minimum: '900', maximum: '30000', step: '300' },
    });
    await complete();
    expect(amountFeedback().getByRole('alert')).toHaveTextContent(
      'Review the amount and try the original request again.',
    );
    api.preview.mockImplementation((request) =>
      Promise.resolve({ ok: true, data: previewData(request) }),
    );
    fireEvent.change(input, { target: { value: amount } });
    const card = checkoutFor('card');
    expect(card).toBeDisabled();
    expect(amountFeedback().getByRole('alert')).toHaveTextContent(feedback);
    expect(input).toHaveAttribute('aria-invalid', 'false');
    await complete();
    expect(card).toBeEnabled();
    expect(amountFeedback().queryByRole('alert')).not.toBeInTheDocument();
    expect(api.create).not.toHaveBeenCalled();
  },
);

test('an updated Stripe capability clears previous merchant limits before its fresh preview returns', async () => {
  const { api, updateStripe } = display('20.00', {
    code: 'topup_amount_step_invalid',
    limits: { provider: 'stripe', minimum: '500', maximum: '100000', step: '300' },
  });
  await complete();
  expect(amountFeedback().getByRole('alert')).toHaveTextContent(
    'Review the amount and try the original request again.',
  );
  const reads = api.preview.mock.calls.length;
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockReturnValue(pending.promise);
  updateStripe({ ...stripeCapabilities, maxQuantity: stripeCapabilities.maxQuantity + 1 });
  await complete();
  expect(
    api.preview.mock.calls.slice(reads).some(([input]) => input.providers?.includes('stripe')),
  ).toBe(true);
  expect(amountFeedback().queryByRole('alert')).not.toBeInTheDocument();
  act(() =>
    pending.resolve({
      ok: true,
      data: previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' }),
    }),
  );
  await complete();
  expect(checkoutFor('card')).toBeEnabled();
});

function paymentHeader() {
  const header = screen.getByRole('heading', { name: 'Payment method' }).parentElement;
  if (!header) throw new Error('Missing payment method header');
  return within(header);
}

function amountFeedback() {
  const field = screen.getByRole('textbox', { name: 'Amount (USD)' }).parentElement;
  if (!field) throw new Error('Missing amount field');
  return within(field);
}
