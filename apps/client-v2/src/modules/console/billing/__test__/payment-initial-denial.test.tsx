import { checkoutFor } from './checkout-controls';
import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { RechargeOrdersPage } from '../testing/order-query';
import { WalletPage } from '../wallet-page';
import { StripeTopupHarness as StripeTopupForm, chooseStripeDraft } from './topup-harness';
import { NowTopupHarness as TopupForm } from './topup-harness';
import { capabilities, wallet } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  previewData,
  stripeActions,
  stripeCapabilities,
  stripeOrder,
  stripePage,
} from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleErrorRecovery: vi.fn(),
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

test('a server-rendered identity denial hides Stripe history from the existing client view', () => {
  const load = vi.fn();
  const view = render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [stripeOrder] } }}
        load={load}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.getByText('321')).toBeVisible();
  view.rerender(
    <ConsoleTestProvider>
      <RechargeOrdersPage initial={{ ok: false, error: { kind: 'forbidden' } }} load={load} />
    </ConsoleTestProvider>,
  );
  fireEvent(window, new Event('focus'));
  expect(load).not.toHaveBeenCalled();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});

test('a server-rendered identity denial hides wallet and prevents automatic return reads', () => {
  const load = vi.fn().mockReturnValue(new Promise(() => {}));
  const view = render(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load}>
        <WalletPage initial={walletSnapshot({ ok: true, data: wallet })} refreshOnFocus />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  expect(screen.getByText('Balance')).toBeVisible();
  view.rerender(
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={load}>
        <WalletPage
          initial={walletSnapshot({ ok: false, error: { kind: 'forbidden' } })}

          refreshOnFocus
        />
      </WalletQueryTestProvider>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByText('Balance')).not.toBeInTheDocument();
  fireEvent(window, new Event('focus'));
  expect(load).not.toHaveBeenCalled();
});

test('a server-rendered identity denial blocks a late quote from creating a checkout', async () => {
  const api = stripeActions();
  const quote = Promise.withResolvers<Awaited<ReturnType<typeof api.preview>>>();
  api.preview.mockReturnValue(quote.promise);
  const shared = {
    actions: api,
    scope: 'initial-denial',
  };
  const view = render(
    <ConsoleTestProvider>
      <StripeTopupForm initial={{ ok: true, data: stripeCapabilities }} {...shared} />
    </ConsoleTestProvider>,
  );
  chooseStripeDraft();
  fireEvent.change(screen.getByRole('textbox'), { target: { value: '5' } });
  fireEvent.click(checkoutFor('card'));
  view.rerender(
    <ConsoleTestProvider>
      <StripeTopupForm initial={{ ok: false, error: { kind: 'forbidden' } }} {...shared} />
    </ConsoleTestProvider>,
  );
  await act(async () => {
    quote.resolve({
      ok: true,
      data: previewData({ amountUsdCents: String(5 * 100), payCurrency: 'usdttrc20' }),
    });
    await quote.promise;
  });
  expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  expect(api.create).not.toHaveBeenCalled();
});

test('a server-rendered identity denial hides the retained NOWPayments form', () => {
  const actions = { capabilities: vi.fn(), create: vi.fn() };
  const view = render(
    <ConsoleTestProvider>
      <TopupForm initial={{ ok: true, data: capabilities }} actions={actions} />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: '$20' }));
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeVisible();
  view.rerender(
    <ConsoleTestProvider>
      <TopupForm initial={{ ok: false, error: { kind: 'forbidden' } }} actions={actions} />
    </ConsoleTestProvider>,
  );
  expect(screen.queryByRole('textbox', { name: 'Amount (USD)' })).not.toBeInTheDocument();
});
