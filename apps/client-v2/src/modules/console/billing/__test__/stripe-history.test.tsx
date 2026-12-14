import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { RechargeOrdersPage } from '../testing/order-query';
import { mockCheckoutTab } from './payment-tab-fixture';
import { stripeActions, stripeOrder, stripePage } from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleErrorRecovery: vi.fn(),
  useConsoleAccount: () => ({ id: '42', issuer: 'core-a' }),
}));
beforeEach(() => {
  sessionStorage.clear();
  mockCheckoutTab();
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

test('unified history has no channel tabs and preserves native pagination and numeric IDs', async () => {
  const api = stripeActions();
  api.list.mockResolvedValue({
    ok: true,
    data: {
      page: 2,
      size: 20,
      total: 21,
      items: [{ ...stripeOrder, id: '322', tradeNo: 'second-native-page' }],
    },
  });
  render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 21, items: [stripeOrder] } }}
        load={api.list}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.queryAllByRole('tab')).toHaveLength(0);
  const panel = screen.getByRole('region', { name: 'Payment orders' });
  const table = within(panel).getByRole('table', { name: 'Payment orders' });
  expect(within(table).getByText('321').closest('a')).toBeNull();
  expect(table).toHaveTextContent('stripe-native-321');
  expect(table.querySelector('time')).toHaveAttribute('datetime', '2026-11-09T08:00:00.000Z');
  expect(panel).toHaveTextContent('21');
  fireEvent.click(within(panel).getByRole('button', { name: 'Next page' }));
  expect(api.list).toHaveBeenCalledExactlyOnceWith({ page: 2, size: 20 });
  expect(await within(panel).findByText('second-native-page')).toBeVisible();
  expect(within(panel).queryByText('321')).not.toBeInTheDocument();
});

test('native provider and method survive the list, non-Stripe money never becomes Stripe credits', () => {
  render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{
          ok: true,
          data: {
            ...stripePage,
            total: 3,
            items: [
              stripeOrder,
              {
                ...stripeOrder,
                id: '324',
                paymentProvider: 'epay',
                paymentMethod: 'alipay',
                amountUsdCents: '1234',
                creditMicro: null,
              },
              {
                ...stripeOrder,
                id: '325',
                paymentProvider: 'nowpayments',
                paymentMethod: 'usdcsol',
                amountUsdCents: '1501',
                creditMicro: null,
              },
            ],
          },
        }}
        load={stripeActions().list}
      />
    </ConsoleTestProvider>,
  );
  const rows = screen.getAllByRole('row');
  expect(rows[1]).toHaveTextContent('Pay $5.00 · Receive 500.0000 credits');
  expect(rows[1]).toHaveTextContent('Awaiting credit');
  expect(rows[2]).toHaveTextContent('epay');
  expect(rows[2]).toHaveTextContent('alipay');
  expect(rows[2]).toHaveTextContent('$12.34');
  expect(rows[2]).not.toHaveTextContent('1,234.00');
  expect(screen.getAllByRole('table')).toHaveLength(1);
  expect(screen.queryAllByRole('tab')).toHaveLength(0);
  expect(rows[3]).toHaveTextContent('nowpayments');
  expect(rows[3]).toHaveTextContent('usdcsol');
  expect(rows[3]).toHaveTextContent('$15.01');
  expect(rows[3]).not.toHaveTextContent('1,501.00');
});

test('manual native history refresh changes pending to credited', async () => {
  const api = stripeActions();
  api.list.mockResolvedValue({
    ok: true,
    data: {
      ...stripePage,
      total: 1,
      items: [{ ...stripeOrder, status: 'success', completedAt: '2026-11-09T08:03:00.000Z' }],
    },
  });
  render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [stripeOrder] } }}
        load={api.list}
      />
    </ConsoleTestProvider>,
  );
  expect(screen.queryByText('Credited')).not.toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  expect(await screen.findByText('Credited')).toBeVisible();
  expect(screen.queryByText(/Pay.*Receive/)).not.toBeInTheDocument();
});

test('failed page refresh keeps permitted history and retries the failed page instead of showing fabricated data', async () => {
  const api = stripeActions();
  api.list.mockResolvedValueOnce({ ok: false, error: { kind: 'network' } }).mockResolvedValueOnce({
    ok: true,
    data: { page: 2, size: 20, total: 21, items: [{ ...stripeOrder, id: '329' }] },
  });
  render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 21, items: [stripeOrder] } }}
        load={api.list}
      />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Next page' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('Result pending');
  expect(screen.getByText('321')).toBeVisible();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  expect(await screen.findByText('329')).toBeVisible();
  expect(api.list.mock.calls).toEqual([[{ page: 2, size: 20 }], [{ page: 2, size: 20 }]]);
});

test('native identity failure hides earlier history and ignores focus until an explicit refresh', async () => {
  const api = stripeActions();
  api.list.mockResolvedValue({ ok: false, error: { kind: 'session-changed' } });
  render(
    <ConsoleTestProvider>
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [stripeOrder] } }}
        load={api.list}
      />
    </ConsoleTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await waitFor(() => expect(screen.queryByRole('table')).not.toBeInTheDocument());
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  expect(api.list).toHaveBeenCalledOnce();
});

test('RTL Stripe history keeps native IDs, payment amounts and credit estimates isolated', () => {
  render(
    <ConsoleTestProvider initialLocale="ar">
      <RechargeOrdersPage
        initial={{ ok: true, data: { ...stripePage, total: 1, items: [stripeOrder] } }}
        load={stripeActions().list}
      />
    </ConsoleTestProvider>,
  );
  const table = screen.getByRole('table');
  expect(within(table).getByText('321').tagName).toBe('BDI');
  const [, , monetaryCell] = screen.getAllByRole('cell');
  expect(monetaryCell.querySelector('bdi')).not.toBeNull();
  expect(screen.queryByRole('link', { name: '321' })).not.toBeInTheDocument();
});
