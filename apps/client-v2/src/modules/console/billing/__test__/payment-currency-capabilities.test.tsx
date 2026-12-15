import { checkoutFor } from './checkout-controls';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentTopupPanel } from '../testing/payment-query';
import { paymentIntentScope, savePaymentIntent } from '../payment-intent-storage';
import { capabilities } from './payment-fixtures';
import { stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
const owner = { id: '42', issuer: 'core-a' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});
function display(single = false) {
  const now = {
    capabilities: vi.fn(),
    create: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } }),
  };
  const stripe = stripeActions();
  function content(onlyDefault: boolean) {
    return (
      <ConsoleTestProvider>
        <PaymentTopupPanel
          capabilities={{
            ok: true,
            data: {
              ...capabilities,
              paymentOptions: onlyDefault
                ? capabilities.paymentOptions.slice(0, 1)
                : capabilities.paymentOptions,
            },
          }}
          actions={now}
          stripeCapabilities={{ ok: true, data: stripeCapabilities }}
          stripeActions={stripe}
          loadPreview={stripe.preview}
          scope="currency-capabilities"
        />
      </ConsoleTestProvider>
    );
  }
  return { ...render(content(single)), content, now };
}
test('new orders offer exactly the enabled networks after capabilities change', async () => {
  const f = display();
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  expect(screen.getByRole('button', { name: 'USDC · Solana' })).toBeVisible();
  f.rerender(f.content(true));
  expect(screen.queryByRole('button', { name: 'USDC · Solana' })).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' })).toBeEnabled();
  f.rerender(f.content(false));
  fireEvent.click(screen.getByRole('button', { name: 'USDC · Solana' }));
  await waitFor(() =>
    expect(f.now.create).toHaveBeenCalledExactlyOnceWith(
      expect.objectContaining({
        payCurrency: 'usdcsol',
        amountUsdCents: '2000',
      }),
    ),
  );
});
test('capability changes preserve an unresolved payment original network key and fee mode', async () => {
  const intent = {
    key: '22222222-2222-4222-8222-222222222222',
    amountUsdCents: '2000',
    payCurrency: 'usdcsol' as const,
    feeMode: 'on_top' as const,
  };
  savePaymentIntent(paymentIntentScope(owner), intent);
  const f = display(true);
  fireEvent.click(screen.getByRole('button', { name: 'Resume payment' }));
  await waitFor(() => expect(f.now.create).toHaveBeenCalledExactlyOnceWith(intent));
});
