import { checkoutFor } from './checkout-controls';
import { previewData } from './stripe-ui-fixtures';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { StripeTopupHarness as StripeTopupForm, chooseStripeDraft } from './topup-harness';
import { hasStripeAttempt, stripeAttemptScope } from '../stripe-attempt-storage';
import type { StripeActions } from '../stripe-contract';
import { stripeActions, stripeCapabilities, createdCheckout } from './stripe-ui-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';

vi.mock('../../account', () => ({
  useConsoleErrorRecovery: vi.fn(),
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});
const scope = stripeAttemptScope({ id: '42', issuer: 'core-a' });
function display(api = stripeActions()) {
  const view = render(
    <ConsoleTestProvider>
      <StripeTopupForm
        initial={{ ok: true, data: stripeCapabilities }}
        actions={api}
        scope={scope}
      />
    </ConsoleTestProvider>,
  );
  if (!hasStripeAttempt(scope)) chooseStripeDraft();
  return view;
}
async function start() {
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
  await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
  fireEvent.click(checkoutFor('card'));
  await act(async () => {
    await Promise.resolve();
  });
}

test('popup recovery storage failure keeps the original unknown request and never navigates the reserved tab', async () => {
  const api = stripeActions();
  const popup = mockCheckoutTab();
  vi.spyOn(popup.tab, 'sessionStorage', 'get').mockImplementation(() => {
    throw new Error('popup storage denied');
  });
  display(api);
  await start();
  expect(await screen.findByText(/payment page could not be opened/)).toBeVisible();
  expect(hasStripeAttempt(scope)).toBe(true);
  expect(popup.replace).not.toHaveBeenCalled();
  expect(popup.close).toHaveBeenCalled();
  expect(api.create).toHaveBeenCalledOnce();
  fireEvent(window, new Event('focus'));
  expect(api.create).toHaveBeenCalledOnce();
});

test('closing the Stripe tab during creation leaves lookup and explicit new topup as the only recovery', async () => {
  const api = stripeActions();
  const slow = Promise.withResolvers<Awaited<ReturnType<StripeActions['create']>>>();
  api.create.mockReturnValue(slow.promise);
  const popup = mockCheckoutTab();
  display(api);
  await start();
  Object.defineProperty(popup.tab, 'closed', { value: true, configurable: true });
  await act(async () => {
    slow.resolve({ ok: true, data: createdCheckout(5) });
    await slow.promise;
  });
  expect(await screen.findByText(/payment page could not be opened/)).toBeVisible();
  expect(screen.getByRole('alert')).toHaveTextContent(/check your payment orders/i);
  expect(checkoutFor('card')).toBeVisible();
  expect(popup.replace).not.toHaveBeenCalled();
  expect(hasStripeAttempt(scope)).toBe(true);
});

test('a quote for a different purchase quantity cannot confirm the current input', async () => {
  const api = stripeActions();
  api.preview.mockResolvedValue({
    ok: true,
    data: previewData({ amountUsdCents: String(6 * 100), payCurrency: 'usdttrc20' }),
  });
  display(api);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
  fireEvent.click(checkoutFor('card'));
  const amountField = screen.getByRole('textbox', { name: 'Amount (USD)' }).parentElement;
  if (!amountField) throw new Error('Missing amount field');
  await within(amountField).findByText(
    'The service returned an unexpected response. Please try again.',
  );
  expect(checkoutFor('card')).toBeDisabled();
  expect(
    screen.queryByRole('button', { name: 'Confirm and go to payment' }),
  ).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test('a denied Stripe quote hides its previous amount and all creation controls', async () => {
  const api = stripeActions();
  api.preview.mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } });
  display(api);
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
  fireEvent.click(checkoutFor('card'));
  await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  expect(
    screen.queryByRole('button', { name: 'Confirm and go to payment' }),
  ).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});
