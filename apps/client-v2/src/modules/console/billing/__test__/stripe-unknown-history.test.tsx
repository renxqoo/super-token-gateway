import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthError } from '../../../auth';
import { beginStripeAttempt, stripeAttemptScope } from '../stripe-attempt-storage';
import { BillingPage, paymentSnapshot } from '../testing/payment-query';
import { walletSnapshot } from '../testing/wallet-query';
import { capabilities, wallet } from './payment-fixtures';
import { mockCheckoutTab } from './payment-tab-fixture';
import {
  createdCheckout,
  stripeActions,
  stripeCapabilities,
  stripeOrder,
  stripePage,
} from './stripe-ui-fixtures';

const owner = { id: '42', issuer: 'core-a' };
const scope = stripeAttemptScope(owner);
const unresolved =
  'The operation outcome is unknown. Check the original operation before trying again.';
vi.mock('../../account', () => ({
  useConsoleAccount: () => owner,
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => {
  sessionStorage.clear();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

function setup() {
  const api = stripeActions();
  const popup = mockCheckoutTab();
  const reads = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = new URL(
      input instanceof Request ? input.url : input.toString(),
      'https://oneaster.test',
    );
    if (url.pathname !== '/api/console/billing/orders') throw new Error('Unexpected request');
    expect(url.searchParams.has('keyword')).toBe(false);
    expect(init?.method ?? 'GET').toBe('GET');
    expect(new Headers(init?.headers).get('X-OneAster-Owner')).toBe(owner.id);
    expect(new Headers(init?.headers).get('X-OneAster-Issuer')).toBe(owner.issuer);
    return Response.json(await api.list({ page: 1, size: 20 }));
  });
  function display() {
    vi.spyOn(globalThis, 'fetch').mockImplementation(reads);
    return render(
      <ConsoleTestProvider>
        <BillingPage
          wallet={walletSnapshot({ ok: true, data: { ...wallet, userId: owner.id } }, owner)}
          orders={paymentSnapshot({ ok: true, data: stripePage }, owner)}
          capabilities={{ ok: true, data: capabilities }}
          actions={{
            create: vi.fn(),
            capabilities: () => Promise.resolve({ ok: true, data: capabilities }),
          }}
          stripeCapabilities={{ ok: true, data: stripeCapabilities }}
          stripeActions={api}
          loadPreview={api.preview}
        />
      </ConsoleTestProvider>,
    );
  }
  return { api, popup, display };
}

function historyTab() {
  return screen.getByRole('tab', { name: 'Payment history' });
}

function topupTab() {
  return screen.getByRole('tab', { name: 'Add credits' });
}

function checkoutButton() {
  return screen.getByRole('button', { name: /Visa/i });
}

function expectNoReviewNotice() {
  expect(screen.queryByText(unresolved)).not.toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Start another top up' })).not.toBeInTheDocument();
}

async function start() {
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '5' },
  });
  const cta = checkoutButton();
  await waitFor(() => expect(cta).toBeEnabled());
  fireEvent.click(cta);
}

test('billing opens on an empty top up form with separate ledger access and no automatic checkout', () => {
  const { display, api } = setup();
  display();
  expect(screen.getByRole('heading', { name: 'Choose a payment amount' })).toBeVisible();
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('');
  const presets = within(screen.getByRole('group', { name: 'Choose a payment amount' }));
  expect(presets.getAllByRole('button', { pressed: false })).toHaveLength(6);
  expect(screen.queryByRole('heading', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(screen.queryByRole('group', { name: 'Payment method' })).not.toBeInTheDocument();
  expect(topupTab()).toHaveAttribute('aria-selected', 'true');
  expect(screen.getByRole('tab', { name: 'Account ledger' })).toHaveAttribute(
    'aria-selected',
    'false',
  );
  expect(historyTab()).toHaveAttribute('aria-selected', 'false');
  expect(api.create).not.toHaveBeenCalled();
});

test.each<AuthError>([
  { kind: 'timeout' },
  { kind: 'network', httpStatus: 503 },
  { kind: 'invalid-response' },
])(
  'a lost Stripe create ($kind) keeps checkout usable across reload and only an explicit payment creates another order',
  async (error) => {
    const { api, display, popup } = setup();
    api.create.mockResolvedValueOnce({ ok: false, error });
    const view = display();
    await start();
    await waitFor(() => expect(api.list).toHaveBeenCalledOnce());
    expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('5');
    expect(popup.replace).not.toHaveBeenCalled();
    expect(popup.close).toHaveBeenCalled();

    view.unmount();
    display();
    await waitFor(() => expect(api.list).toHaveBeenCalledTimes(2));
    fireEvent.click(historyTab());
    expect(await screen.findByRole('cell', { name: 'No orders.' })).toBeVisible();
    fireEvent.click(topupTab());
    expectNoReviewNotice();
    expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('');
    expect(api.create).toHaveBeenCalledOnce();

    const next = mockCheckoutTab();
    await start();
    await waitFor(() => expect(next.replace).toHaveBeenCalledWith(createdCheckout(5).checkoutUrl));
    expect(api.create).toHaveBeenCalledTimes(2);
  },
);

test('a malformed checkout URL reads fresh history after an earlier empty page without claiming another paid order', async () => {
  const { api, display, popup } = setup();
  api.create.mockResolvedValue({
    ok: true,
    data: { ...createdCheckout(5), checkoutUrl: 'https://evil.test/pay' },
  });
  display();
  fireEvent.click(historyTab());
  expect(await screen.findByRole('cell', { name: 'No orders.' })).toBeVisible();
  fireEvent.click(topupTab());
  api.list.mockResolvedValue({
    ok: true,
    data: {
      ...stripePage,
      total: 1,
      items: [{ ...stripeOrder, tradeNo: 'older-paid-order', status: 'success' }],
    },
  });
  await start();
  await waitFor(() => expect(popup.close).toHaveBeenCalled());
  fireEvent.click(historyTab());
  const table = await screen.findByRole('table', { name: 'Payment orders' });
  expect(within(table).getByText('older-paid-order')).toBeVisible();
  expectNoReviewNotice();
  expect(screen.queryByRole('region', { name: 'Order details' })).not.toBeInTheDocument();
  expect(api.create).toHaveBeenCalledOnce();
  expect(popup.replace).not.toHaveBeenCalled();
});

test('failed history reads for an interrupted checkout allow manual refresh and keep top up usable', async () => {
  const { api, display } = setup();
  beginStripeAttempt(scope);
  api.list.mockResolvedValue({ ok: false, error: { kind: 'network' } });
  display();
  await waitFor(() => expect(api.list).toHaveBeenCalledOnce());
  fireEvent.click(historyTab());
  expect(await screen.findByRole('alert')).toBeVisible();
  expectNoReviewNotice();
  fireEvent.click(topupTab());
  expect(topupTab()).toHaveAttribute('aria-selected', 'true');
  fireEvent.click(historyTab());
  expect(await screen.findByRole('alert')).toBeVisible();
  api.list.mockResolvedValue({ ok: true, data: stripePage });
  const refresh = screen.getByRole('button', { name: 'Refresh order' });
  await waitFor(() => expect(refresh).toBeEnabled());
  fireEvent.click(refresh);
  expect(await screen.findByRole('cell', { name: 'No orders.' })).toBeVisible();
  fireEvent.click(topupTab());
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
});

test('a confirmed business rejection does not leave an unknown payment or request order history on reload', async () => {
  const { api, display } = setup();
  api.create.mockResolvedValue({ ok: false, error: { kind: 'business', httpStatus: 200 } });
  const view = display();
  await start();
  await screen.findByRole('alert');
  view.unmount();
  display();
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeVisible();
  expect(screen.queryByText(unresolved)).not.toBeInTheDocument();
  expect(api.list).not.toHaveBeenCalled();
  expect(api.create).toHaveBeenCalledOnce();
});

test('switching history tabs while the first Stripe order is in flight cannot send a second order', async () => {
  const { api, display } = setup();
  const pending = Promise.withResolvers<Awaited<ReturnType<typeof api.create>>>();
  api.create.mockReturnValue(pending.promise);
  display();
  await start();
  await waitFor(() => expect(api.create).toHaveBeenCalledOnce());
  fireEvent.click(historyTab());
  fireEvent.click(topupTab());
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toBeDisabled();
  const cta = checkoutButton();
  expect(cta).toBeDisabled();
  fireEvent.click(cta);
  await act(async () => {
    pending.resolve({ ok: false, error: { kind: 'timeout' } });
    await pending.promise;
  });
  expect(api.create).toHaveBeenCalledOnce();
  await waitFor(() => expect(cta).toBeEnabled());
  expectNoReviewNotice();
});

test('empty ledger preserves the payment draft without creating a transaction', () => {
  const { display, api } = setup();
  display();
  fireEvent.change(screen.getByRole('textbox', { name: 'Amount (USD)' }), {
    target: { value: '27' },
  });
  fireEvent.click(screen.getByRole('tab', { name: 'Account ledger' }));
  const panel = screen.getByRole('tabpanel', { name: 'Account ledger' });
  expect(within(panel).getByRole('columnheader', { name: 'Balance change' })).toBeVisible();
  expect(within(panel).getByRole('cell', { name: 'No ledger entries' })).toBeVisible();
  expect(within(panel).getByRole('button', { name: 'Export CSV' })).toBeDisabled();
  fireEvent.click(topupTab());
  expect(screen.getByRole('textbox', { name: 'Amount (USD)' })).toHaveValue('27');
  expect(api.create).not.toHaveBeenCalled();
});

test('the wallet only offers top up, payment history, ledger and invoices', () => {
  const { display } = setup();
  display();
  const tabs = within(screen.getByRole('tablist'));
  expect(tabs.getAllByRole('tab')).toHaveLength(4);
  for (const name of ['Add credits', 'Payment history', 'Account ledger', 'Invoices']) {
    expect(tabs.getByRole('tab', { name })).toBeVisible();
  }
  expect(screen.queryByText('Spending alerts')).not.toBeInTheDocument();
});

test('invoice preview only enables copying for complete details and keeps private fields out of the ticket URL', () => {
  const { display, api } = setup();
  display();
  fireEvent.click(screen.getByRole('tab', { name: 'Invoices' }));
  const panel = within(screen.getByRole('tabpanel', { name: 'Invoices' }));
  fireEvent.change(panel.getByRole('textbox', { name: /Company name/ }), {
    target: { value: ' Acme ' },
  });
  expect(panel.queryByRole('button', { name: 'Copy' })).toBeNull();
  fireEvent.change(panel.getByRole('textbox', { name: /Order ID/ }), {
    target: { value: 'ABC-01' },
  });
  fireEvent.change(panel.getByRole('textbox', { name: /Tax ID/ }), {
    target: { value: 'private-tax-id' },
  });
  expect(panel.getByText('Acme')).toBeVisible();
  expect(panel.getByRole('button', { name: 'Copy' })).toBeEnabled();
  expect(panel.getByRole('link', { name: /Open a billing ticket/ })).toHaveAttribute(
    'href',
    '/console/support/new',
  );
  expect(panel.getByRole('cell', { name: 'No records' })).toBeVisible();
  expect(api.create).not.toHaveBeenCalled();
});
