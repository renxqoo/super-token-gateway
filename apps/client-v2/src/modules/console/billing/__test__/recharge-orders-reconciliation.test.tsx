import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { RechargeOrdersPage } from '../testing/order-query';
import { mockCheckoutTab } from './payment-tab-fixture';
import { stripeActions, stripeOrder, stripePage } from './stripe-ui-fixtures';
import type { StripeOrder } from '../stripe-contract';

vi.mock('../../account', () => ({
  useConsoleErrorRecovery: vi.fn(),
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
}));

beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
  vi.restoreAllMocks();
});

const orders: StripeOrder[] = [
  {
    ...stripeOrder,
    id: '101',
    tradeNo: '=SUM(A1:A2)',
    paymentProvider: 'stripe',
    paymentMethod: 'card',
    amountUsdCents: '500',
    creditMicro: '500001',
    status: 'success',
    createdAt: '2026-11-01T10:00:00+08:00',
    completedAt: '2026-11-01T10:05:00+08:00',
  },
  {
    ...stripeOrder,
    id: '102',
    tradeNo: 'stripe-paid-102',
    paymentProvider: 'stripe',
    paymentMethod: 'card',
    amountUsdCents: '1000',
    creditMicro: '1000002',
    status: 'success',
    createdAt: '2026-11-02T04:00:00Z',
    completedAt: '2026-11-02T04:02:00Z',
  },
  {
    ...stripeOrder,
    id: '103',
    tradeNo: 'now-open-103',
    paymentProvider: 'nowpayments',
    paymentMethod: 'usdttrc20',
    amountUsdCents: '2000',
    creditMicro: '2000000',
    status: 'pending',
    createdAt: '2026-11-03T12:00:00Z',
    completedAt: null,
  },
  {
    ...stripeOrder,
    id: '104',
    tradeNo: 'epay-exp-104',
    paymentProvider: 'epay',
    paymentMethod: 'alipay',
    amountUsdCents: '1500',
    creditMicro: null,
    status: 'expired',
    createdAt: '2026-11-04T15:00:00Z',
    completedAt: null,
  },
  {
    ...stripeOrder,
    id: '105',
    tradeNo: 'now-fail-105',
    paymentProvider: 'nowpayments',
    paymentMethod: 'usdcsol',
    amountUsdCents: '750',
    creditMicro: null,
    status: 'failed',
    createdAt: '2026-11-05T18:00:00Z',
    completedAt: null,
  },
];

function renderOrders(items: StripeOrder[] = orders) {
  return render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: items.length, items } }}
        load={stripeActions().list}
      />
    </ConsoleTestProvider>,
  );
}

test('filters loaded page orders by status and computes exact four-decimal reconciliation totals', async () => {
  const user = userEvent.setup();
  renderOrders();

  const summary = screen.getByText('5 orders on page').closest('div')?.parentElement;
  if (!summary) throw new Error('Expected reconciliation summary');
  expect(within(summary).getByText('$57.50')).toBeVisible();
  expect(within(summary).getByText('150.0003')).toBeVisible();
  expect(screen.getAllByRole('row')).toHaveLength(6);

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Credited' }));

  expect(within(summary).getByText('2 orders on page')).toBeVisible();
  expect(within(summary).getByText('$15.00')).toBeVisible();
  expect(within(summary).getByText('150.0003')).toBeVisible();
  const table = screen.getByRole('table', { name: 'Payment orders' });
  expect(within(table).getAllByRole('row')).toHaveLength(3);
  expect(within(table).getByText('101')).toBeVisible();
  expect(within(table).getByText('50.0001')).toBeVisible();
  expect(within(table).getByText('102')).toBeVisible();
  expect(within(table).getByText('100.0002')).toBeVisible();
  expect(within(table).queryByText('103')).not.toBeInTheDocument();

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Awaiting credit' }));

  expect(within(summary).getByText('1 orders on page')).toBeVisible();
  expect(within(summary).getByText('$20.00')).toBeVisible();
  expect(within(summary).getByText('0.0000')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('103')).toBeVisible();

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Expired' }));
  expect(within(summary).getByText('$15.00')).toBeVisible();
  expect(within(summary).getByText('0.0000')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('104')).toBeVisible();

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Failed' }));
  expect(within(summary).getByText('$7.50')).toBeVisible();
  expect(within(summary).getByText('0.0000')).toBeVisible();
  expect(within(screen.getByRole('table')).getByText('105')).toBeVisible();

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'All statuses' }));
  expect(within(summary).getByText('5 orders on page')).toBeVisible();
  expect(screen.getAllByRole('row')).toHaveLength(6);
});

test('exports visible orders as UTF-8 BOM CSV with formula sanitization, exact plain credits and toast feedback', async () => {
  const user = userEvent.setup();
  let capturedBlob: Blob | undefined;
  let capturedFilename: string | undefined;
  vi.spyOn(URL, 'createObjectURL').mockImplementation((blob) => {
    if (blob instanceof Blob) capturedBlob = blob;
    return 'blob:orders-export';
  });
  const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    capturedFilename = this.download;
  });

  renderOrders();

  fireEvent.click(screen.getByRole('button', { name: 'Export orders CSV' }));

  await screen.findByText('CSV exported');
  expect(capturedFilename).toBe('oneaster_personal_recharge-orders_20261101-20261105_utc.csv');
  expect(revoke).toHaveBeenCalledWith('blob:orders-export');
  if (!capturedBlob) throw new Error('Expected exported CSV blob');
  const text = await capturedBlob.text();
  expect(text.startsWith('\ufeff')).toBe(true);
  expect(text).toBe(
    [
      '\ufefforder_id,trade_no,provider,method,amount_usd,credited_credits,credited_micro,status,created_at_utc,paid_at_utc',
      "101,'=SUM(A1:A2),stripe,card,5.00,50.0001,500001,paid,2026-11-01T02:00:00.000Z,2026-11-01T02:05:00.000Z",
      '102,stripe-paid-102,stripe,card,10.00,100.0002,1000002,paid,2026-11-02T04:00:00.000Z,2026-11-02T04:02:00.000Z',
      '103,now-open-103,nowpayments,usdttrc20,20.00,200.0000,2000000,open,2026-11-03T12:00:00.000Z,',
      '104,epay-exp-104,epay,alipay,15.00,,,expired,2026-11-04T15:00:00.000Z,',
      '105,now-fail-105,nowpayments,usdcsol,7.50,,,failed,2026-11-05T18:00:00.000Z,',
      '',
    ].join('\r\n'),
  );

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Credited' }));
  fireEvent.click(screen.getByRole('button', { name: 'Export orders CSV' }));

  await waitFor(() =>
    expect(capturedFilename).toBe('oneaster_personal_recharge-orders_20261101-20261102_utc.csv'),
  );
  if (!capturedBlob) throw new Error('Expected filtered CSV blob');
  const filteredText = await capturedBlob.text();
  expect(filteredText.split('\r\n')).toHaveLength(4);
});

test('disables CSV export when no orders match the active filter', async () => {
  const user = userEvent.setup();
  renderOrders([orders[0]]);

  const exportButton = screen.getByRole('button', { name: 'Export orders CSV' });
  expect(exportButton).toBeEnabled();

  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Failed' }));

  expect(exportButton).toBeDisabled();
  expect(screen.getByRole('cell', { name: 'No matching records' })).toBeVisible();
});

test('a provider-completed order without recorded wallet credit is excluded from the credited filter', async () => {
  const user = userEvent.setup();
  renderOrders([{ ...orders[0], creditMicro: null }, orders[1]]);
  const historical = screen.getByText(orders[0].tradeNo).closest('tr');
  expect(historical).toHaveTextContent('Provider completed');
  expect(historical?.querySelectorAll('td')[3]).toHaveTextContent(/^-$/);
  await user.click(screen.getByRole('combobox', { name: 'Filter by status' }));
  await user.click(await screen.findByRole('option', { name: 'Credited' }));
  expect(screen.queryByText(orders[0].tradeNo)).toBeNull();
  expect(screen.getByText(orders[1].tradeNo)).toBeVisible();
});

test('a Stripe order without a price snapshot keeps the row and page total unknown when another price is known', () => {
  renderOrders([{ ...orders[0], amountUsdCents: null }, orders[1]]);
  const legacy = screen.getByRole('row', { name: /SUM/ });
  expect(within(legacy).getAllByRole('cell')[2]).toHaveTextContent(/^-$/);
  expect(within(legacy).getByText('50.0001')).toBeVisible();
  const summary = screen.getByText('2 orders on page').closest('div')?.parentElement;
  if (!summary) throw new Error('Missing reconciliation summary');
  expect(within(summary).getByText('-')).toBeVisible();
  expect(screen.getByRole('row', { name: /stripe-paid-102/ })).toHaveTextContent('$10.00');
});
