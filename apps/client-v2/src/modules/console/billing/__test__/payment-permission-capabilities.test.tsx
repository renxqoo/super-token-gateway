import { checkoutFor } from './checkout-controls';
import type { PaymentCapabilitiesRead } from '../testing/payment-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { PaymentActions, PaymentCapabilities } from '../payment-contract';
import type { StripeCapabilities } from '../stripe-contract';
import {
  StripeTopupHarness as StripeTopupForm,
  chooseStripeDraft,
  NowTopupHarness as TopupForm,
} from './topup-harness';
import { capabilities } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import { previewData, stripeActions, stripeCapabilities } from './stripe-ui-fixtures';
import { hasStripeAttempt } from '../stripe-attempt-storage';

vi.mock('../../account', () => ({
  useConsoleErrorRecovery: vi.fn(),
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
});
function stripeView(
  initial: AuthResult<StripeCapabilities>,
  api: ReturnType<typeof stripeActions>,
) {
  return (
    <ConsoleTestProvider>
      <StripeTopupForm initial={initial} actions={api} scope="permission-capabilities" />
    </ConsoleTestProvider>
  );
}

test.each(['unauthenticated', 'session-changed', 'forbidden'] as const)(
  'Stripe %s during a quote prevents creation even after server reauthorization',
  async (kind) => {
    const api = stripeActions();
    const popup = mockCheckoutTab();
    const quote = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
    api.preview.mockReturnValueOnce(quote.promise);
    const view = render(stripeView({ ok: true, data: stripeCapabilities }, api));
    chooseStripeDraft();
    fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
    await waitFor(() => expect(api.preview).toHaveBeenCalled());
    expect(checkoutFor('card')).toBeDisabled();
    fireEvent.click(checkoutFor('card'));
    view.rerender(stripeView({ ok: false, error: { kind } }, api));
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    view.rerender(stripeView({ ok: true, data: { ...stripeCapabilities, minQuantity: 3 } }, api));
    if (kind === 'forbidden') {
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      await waitFor(() => expect(screen.getByRole('textbox')).toHaveValue('5'));
    }
    await act(async () => {
      quote.resolve({
        ok: true,
        data: previewData({ amountUsdCents: String(5 * 100), payCurrency: 'usdttrc20' }),
      });
      await quote.promise;
    });
    expect(screen.getByRole('textbox')).toHaveValue('5');
    expect(api.create).not.toHaveBeenCalled();
    expect(popup.popup).not.toHaveBeenCalled();
    expect(hasStripeAttempt('permission-capabilities')).toBe(false);
    await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
    expect(api.capabilities).not.toHaveBeenCalled();
  },
);

test('new authorized Stripe capabilities update min and enabled without clearing the shared draft', async () => {
  const api = stripeActions();
  const view = render(stripeView({ ok: true, data: stripeCapabilities }, api));
  chooseStripeDraft();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '5.00' } });
  view.rerender(stripeView({ ok: true, data: { ...stripeCapabilities, minQuantity: 7 } }, api));
  expect(screen.queryByText('≥ $7.00')).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
  view.rerender(
    stripeView({ ok: true, data: { ...stripeCapabilities, minQuantity: 7, enabled: false } }, api),
  );
  expect(screen.getByRole('textbox')).toHaveValue('5.00');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  view.rerender(stripeView({ ok: true, data: stripeCapabilities }, api));
  await waitFor(() => expect(checkoutFor('card')).toBeEnabled());
  expect(api.create).not.toHaveBeenCalled();
});

test('a server network error retains Stripe range with feedback until a successful server result recovers', async () => {
  const api = stripeActions();
  const view = render(stripeView({ ok: true, data: stripeCapabilities }, api));
  chooseStripeDraft();
  view.rerender(stripeView({ ok: false, error: { kind: 'network' } }, api));
  expect(screen.getByRole('textbox')).toBeEnabled();
  expect(screen.getByRole('alert')).toHaveTextContent('This payment method could not be loaded');
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  view.rerender(stripeView({ ok: true, data: stripeCapabilities }, api));
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(screen.getByRole('textbox')).toBeEnabled();
});

test('NOW ignores a late internal capability read after a newer server identity denial', async () => {
  const stale = Promise.withResolvers<AuthResult<PaymentCapabilities>>();
  const actions = {
    capabilities: vi.fn<PaymentCapabilitiesRead>().mockReturnValueOnce(stale.promise),
    create: vi.fn<PaymentActions['create']>().mockResolvedValue({
      ok: false,
      error: { kind: 'business', upstreamCode: 'invalid_amount' },
    }),
  };
  const content = (initial: AuthResult<PaymentCapabilities>) => (
    <ConsoleTestProvider>
      <TopupForm initial={initial} actions={actions} />
    </ConsoleTestProvider>
  );
  const view = render(content({ ok: true, data: capabilities }));
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await waitFor(() => expect(actions.capabilities).toHaveBeenCalledOnce());
  view.rerender(content({ ok: false, error: { kind: 'forbidden' } }));
  await act(async () => {
    stale.resolve({ ok: true, data: capabilities });
    await stale.promise;
  });
  expect(screen.queryByRole('button', { name: /Stablecoin/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(actions.create).toHaveBeenCalledOnce();
});

test('a successful server capability result recovers a NOW create-time identity denial without replaying its intent', async () => {
  const actions = {
    capabilities: vi
      .fn<PaymentCapabilitiesRead>()
      .mockResolvedValue({ ok: true, data: capabilities }),
    create: vi
      .fn<PaymentActions['create']>()
      .mockResolvedValue({ ok: false, error: { kind: 'forbidden' } }),
  };
  const content = () => (
    <ConsoleTestProvider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={actions} />
    </ConsoleTestProvider>
  );
  const view = render(content());
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  fireEvent.click(checkoutFor('crypto'));
  fireEvent.click(screen.getByRole('button', { name: 'USDT · TRON (TRC20)' }));
  await waitFor(() => expect(screen.queryByRole('textbox')).not.toBeInTheDocument());
  view.rerender(content());
  expect(screen.getByRole('button', { name: 'Resume payment' })).toBeEnabled();
  await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  expect(actions.create).toHaveBeenCalledOnce();
  expect(actions.capabilities).not.toHaveBeenCalled();
});
