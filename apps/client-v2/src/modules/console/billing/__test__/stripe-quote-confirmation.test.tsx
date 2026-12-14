import { checkoutFor } from './checkout-controls';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { stripeAttemptScope } from '../stripe-attempt-storage';
import type { StripeCheckout } from '../stripe-contract';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  cardPurchase,
  createdCheckout,
  previewData,
  stripeActions,
  stripeCapabilities,
} from './stripe-ui-fixtures';
import { StripeTopupHarness, chooseStripeDraft } from './topup-harness';

const owner = { id: '42', issuer: 'core-a' };
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => sessionStorage.clear());

async function createWithQuote(preview: Partial<StripeCheckout['preview']>) {
  const api = stripeActions();
  const created = createdCheckout(5, preview);
  api.create.mockResolvedValue({ ok: true, data: created });
  const initialTab = mockCheckoutTab();
  render(
    <ConsoleTestProvider>
      <StripeTopupHarness
        actions={api}
        initial={{ ok: true, data: stripeCapabilities }}
        scope={stripeAttemptScope(owner)}
      />
    </ConsoleTestProvider>,
  );
  chooseStripeDraft();
  const card = checkoutFor('card');
  await waitFor(() => expect(card).toBeEnabled());
  fireEvent.click(card);
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  const dialog = await screen.findByRole('dialog', { name: 'Confirm and go to payment' });
  expect(initialTab.replace).not.toHaveBeenCalled();
  return { api, created, initialTab, dialog };
}

test.each([
  { change: 'charge', preview: { payUsdCents: '650' }, price: '$6.50', credits: '500' },
  {
    change: 'credit entitlement',
    preview: { expectedCredits: '500.0001' },
    price: '$5.00',
    credits: '500.0001',
  },
] as const)(
  'a changed $change waits for approval of the created quote and reuses its checkout',
  async ({ preview, price, credits }) => {
    const { api, created, dialog } = await createWithQuote(preview);
    expect(dialog).toHaveTextContent(price);
    expect(dialog).toHaveTextContent(credits);
    const scope = stripeAttemptScope(owner);
    expect(JSON.parse(sessionStorage.getItem(scope) ?? 'null')).toEqual({
      attempted: true,
      tradeNo: created.tradeNo,
    });
    const confirmedTab = mockCheckoutTab();
    fireEvent.click(within(dialog).getByRole('button', { name: 'Confirm and go to payment' }));
    await waitFor(() =>
      expect(confirmedTab.replace).toHaveBeenCalledExactlyOnceWith(created.checkoutUrl),
    );
    const receipt = {
      attempted: true,
      tradeNo: created.tradeNo,
      quote: {
        payUsdCents: created.preview.payUsdCents,
        expectedCredits: created.preview.expectedCredits,
      },
    };
    for (const storage of [sessionStorage, confirmedTab.tab.sessionStorage])
      expect(JSON.parse(storage.getItem(scope) ?? 'null')).toEqual(receipt);
    expect(api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(5));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  },
);

test('dismissing a changed Stripe quote closes the confirmation without opening checkout or creating another order', async () => {
  const { api, initialTab, dialog } = await createWithQuote({ payUsdCents: '650' });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
  await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  expect(initialTab.replace).not.toHaveBeenCalled();
  expect(initialTab.popup).toHaveBeenCalledOnce();
  expect(api.create).toHaveBeenCalledOnce();
});

test('a pending Stripe quote waits for confirmation after showing the charge and four-decimal credit entitlement', async () => {
  const api = stripeActions();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockImplementation((input) =>
    input.providers?.includes('stripe') && !input.wechat
      ? pending.promise
      : Promise.resolve({ ok: true, data: previewData(input) }),
  );
  const popup = mockCheckoutTab();
  render(
    <ConsoleTestProvider>
      <StripeTopupHarness
        actions={api}
        initial={{ ok: true, data: stripeCapabilities }}
        scope={stripeAttemptScope(owner)}
      />
    </ConsoleTestProvider>,
  );
  chooseStripeDraft();
  const submit = checkoutFor('card');
  await waitFor(() => expect(checkoutFor('wechat')).toBeEnabled());
  for (const method of ['alipay', 'card'] as const) {
    const button = checkoutFor(method);
    expect(button).toBeDisabled();
    expect(button).toHaveAttribute('aria-busy', 'true');
    expect(within(button).getByRole('status', { name: 'Loading preview…' })).toBeVisible();
  }
  expect(submit).toBeDisabled();
  fireEvent.click(submit);
  await waitFor(() => expect(api.preview).toHaveBeenCalled());
  const quote = previewData({
    amountUsdCents: '500',
    payCurrency: 'usdttrc20',
    providers: ['stripe'],
  });
  if (!quote.methods.stripe?.ok) throw new Error('Missing Stripe fixture');
  quote.methods.stripe.data.expectedCredits = '378.1234';
  pending.resolve({ ok: true, data: quote });
  await waitFor(() =>
    expect(submit).toHaveAccessibleDescription('Payment amount $5.00 Expected 378.1234 credits'),
  );
  for (const choice of ['alipay', 'card'] as const) {
    const method = checkoutFor(choice);
    expect(method).toBeEnabled();
    expect(method).toHaveAttribute('aria-busy', 'false');
  }
  expect(popup.popup).not.toHaveBeenCalled();
  expect(api.create).not.toHaveBeenCalled();
  fireEvent.click(submit);
  fireEvent.click(submit);
  await waitFor(() => expect(api.create).toHaveBeenCalledExactlyOnceWith(cardPurchase(5)));
});
