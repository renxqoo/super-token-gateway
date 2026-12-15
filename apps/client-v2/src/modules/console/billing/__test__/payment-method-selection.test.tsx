import { checkoutFor, quotedCheckout } from './checkout-controls';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider, testMessages } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { StripeCapabilities } from '../stripe-contract';
import { PaymentTopupPanel } from '../testing/payment-query';
import { capabilities, order } from './payment-fixtures';
import { stripeActions, stripeCapabilities, stripeCheckout } from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});

function display(minAmountUsdCents = '1500', locale = 'en') {
  const stripe = stripeActions();
  const now = { create: vi.fn(), capabilities: vi.fn() };
  const content = (
    stripeResult: AuthResult<StripeCapabilities> = { ok: true, data: stripeCapabilities },
  ) => (
    <ConsoleTestProvider initialLocale={locale}>
      <PaymentTopupPanel
        capabilities={{ ok: true, data: { ...capabilities, minAmountUsdCents } }}
        actions={now}
        stripeCapabilities={stripeResult}
        stripeActions={stripe}
        loadPreview={stripe.preview}
        scope="method-selection"
      />
    </ConsoleTestProvider>
  );
  return { ...render(content()), content, stripe, now };
}

function enter(value: string) {
  const input = screen.getByRole('textbox');
  fireEvent.focus(input);
  fireEvent.change(input, { target: { value } });
  return input;
}

test.each([
  ['en', 'WeChat Pay', 'Alipay'],
  ['zh', '微信支付', '支付宝'],
  ['zh-TW', '微信支付', '支付寶'],
] as const)(
  'localized wallet choices and independent crypto networks in %s',
  (locale, wechat, alipay) => {
    display('1500', locale);
    fireEvent.click(screen.getByRole('button', { name: '$20' }));
    const methods = within(
      screen.getByRole('group', { name: testMessages[locale].billing.paymentMethod }),
    );
    expect(methods.getAllByRole('button')).toHaveLength(7);
    for (const name of [
      'Stripe (Visa, Mastercard)',
      `Stripe (${wechat})`,
      `Stripe (${alipay})`,
      'Google Pay',
      'Apple Pay',
      /USDT.*USDC/,
      'PayPal',
    ]) {
      expect(methods.getByRole('button', { name })).toBeVisible();
    }
    expect(screen.queryByRole('button', { name: 'USDC · Solana' })).not.toBeInTheDocument();
  },
);

test.each(Object.keys(testMessages))(
  'each payment row shows the quoted amount in %s',
  async (locale) => {
    display('1500', locale);
    enter('20');
    for (const method of ['card', 'alipay', 'wechat', 'crypto'] as const) {
      const button = checkoutFor(method);
      await waitFor(() =>
        expect(button).toHaveAccessibleDescription(
          expect.stringContaining(
            testMessages[locale].payments[method === 'wechat' ? 'amount' : 'quote'],
          ),
        ),
      );
      expect(button).toBeEnabled();
    }
  },
);

test.each(['card', 'alipay', 'google', 'apple', 'paypal'] as const)(
  '%s opens the default USD checkout with a single Stripe order',
  async (method) => {
    const f = display();
    const tab = mockCheckoutTab();
    await userEvent.click(screen.getByRole('button', { name: '$20' }));
    await userEvent.click(
      await quotedCheckout(method, 'Payment amount $20.00 Expected 2,000 credits'),
    );
    expect(f.stripe.create).toHaveBeenCalledExactlyOnceWith({
      amount: 20,
      payment_method: 'stripe',
    });
    expect(tab.replace).toHaveBeenCalledExactlyOnceWith(stripeCheckout);
    expect(f.now.create).not.toHaveBeenCalled();
  },
);

test.each(['Escape', 'close button'])(
  'dismissing the crypto network dialog with %s returns focus without creating an order',
  async (dismiss) => {
    const f = display();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: '$20' }));
    const method = await quotedCheckout(
      'crypto',
      'Payment amount $20.00 Before fees: 2,000 credits',
    );
    expect(method).toHaveAttribute('aria-expanded', 'false');
    expect(method).toHaveAttribute('aria-haspopup', 'dialog');
    method.focus();
    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('dialog', { name: 'Choose currency and network' });
    expect(method).toHaveAttribute('aria-expanded', 'true');
    expect(within(dialog).getByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
    if (dismiss === 'Escape') await user.keyboard('{Escape}');
    else await user.click(within(dialog).getByRole('button', { name: 'Close' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(method).toHaveAttribute('aria-expanded', 'false');
    await waitFor(() => expect(method).toHaveFocus());
    expect(window.open).not.toHaveBeenCalled();
    expect(f.now.create).not.toHaveBeenCalled();
  },
);

test('low amounts show the higher merchant minimum before offering a stablecoin network', () => {
  display('3000');
  for (const amount of ['20', '29.99']) {
    enter(amount);
    expect(checkoutFor('crypto')).toBeDisabled();
    expect(checkoutFor('crypto')).toHaveAccessibleDescription('Enter an amount of at least $30.00');
    expect(screen.queryByRole('button', { name: 'USDC · Solana' })).not.toBeInTheDocument();
  }
  enter('30');
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.getByRole('button', { name: 'USDC · Solana' })).toBeEnabled();
});

test('selecting a network closes the dialog and creates one order for the chosen asset and network', async () => {
  const f = display();
  const tab = mockCheckoutTab();
  f.now.create.mockResolvedValue({
    ok: true,
    data: { order: { ...order, payCurrency: 'usdcsol', amountUsdCents: '5000' }, reused: false },
  });
  fireEvent.click(screen.getByRole('button', { name: '$50' }));
  await userEvent.click(checkoutFor('crypto'));
  const dialog = screen.getByRole('dialog', { name: 'Choose currency and network' });
  await userEvent.click(within(dialog).getByRole('button', { name: 'USDC · Solana' }));
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(tab.replace).toHaveBeenCalledExactlyOnceWith(order.checkoutUrl);
  expect(f.now.create).toHaveBeenCalledExactlyOnceWith(
    expect.objectContaining({
      amountUsdCents: '5000',
      payCurrency: 'usdcsol',
    }),
  );
});

test.each([
  ['', ''],
  ['0', '0'],
  ['20.', '20.'],
  ['20.001', ''],
  ['abc', 'abc'],
])('invalid draft %j hides the payment panel and never requests a quote', (value, accepted) => {
  const f = display();
  const input = enter(value);
  expect(screen.queryByRole('button', { name: 'USDT · TRON (TRC20)' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(input).toHaveValue(accepted);
  expect(f.stripe.preview).not.toHaveBeenCalled();
  expect(f.now.create).not.toHaveBeenCalled();
});

test('invalidating a payable amount prevents opening the network picker and starting checkout', async () => {
  display();
  enter('25');
  expect(checkoutFor('crypto')).toBeEnabled();
  enter('');
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('heading', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'USDC · Solana' })).not.toBeInTheDocument();
  enter('26');
  await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
  expect(checkoutFor('crypto')).toBeEnabled();
});

test.each(['disabled', 'unavailable'] as const)(
  'a valid draft does not keep its credit preview when Stripe becomes %s',
  async (reason) => {
    const f = display();
    enter('20.00');
    expect(await quotedCheckout('card', /\$20\.00 Expected 2,000 credits$/)).toBeVisible();
    f.rerender(
      f.content(
        reason === 'disabled'
          ? { ok: true, data: { ...stripeCapabilities, enabled: false } }
          : { ok: false, error: { kind: 'network' } },
      ),
    );
    expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
    expect(checkoutFor('crypto')).not.toHaveAccessibleDescription(/Expected 2,000 credits/);
  },
);
