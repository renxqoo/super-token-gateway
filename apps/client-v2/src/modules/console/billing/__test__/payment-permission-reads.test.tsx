import { WalletQueryTestProvider, walletSnapshot } from '../testing/wallet-query';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import type { AuthResult } from '../../../auth';
import type { StripeOrderPage } from '../stripe-contract';
import type { WalletBalance } from '../wallet-contract';
import { RechargeOrdersPage } from '../testing/order-query';
import { WalletPage } from '../wallet-page';
import { wallet } from './payment-fixtures';
import { stripeActions, stripeOrder, stripePage } from './stripe-ui-fixtures';

vi.mock('../../account', () => ({ useConsoleErrorRecovery: vi.fn() }));
beforeEach(() => vi.spyOn(document, 'hidden', 'get').mockReturnValue(false));
const orders = { ...stripePage, total: 1, items: [stripeOrder] };

function display(
  initialWallet: AuthResult<WalletBalance>,
  initialOrders: AuthResult<StripeOrderPage>,
  {
    loadWallet,
    loadOrders,
  }: {
    loadWallet: () => Promise<AuthResult<WalletBalance>>;
    loadOrders: ReturnType<typeof stripeActions>['list'];
  },
) {
  return (
    <ConsoleTestProvider>
      <WalletQueryTestProvider read={loadWallet}>
        <WalletPage initial={walletSnapshot(initialWallet)} refreshOnFocus />
      </WalletQueryTestProvider>
      <RechargeOrdersPage initial={initialOrders} load={loadOrders} />
    </ConsoleTestProvider>
  );
}

test.each(['unauthenticated', 'session-changed', 'forbidden'] as const)(
  'new server %s hides wallet and history and stops automatic reads',
  (kind) => {
    const loadWallet = vi.fn();
    const loadOrders = stripeActions().list;
    const view = render(
      display({ ok: true, data: wallet }, { ok: true, data: orders }, { loadWallet, loadOrders }),
    );
    view.rerender(
      display(
        { ok: false, error: { kind } },
        { ok: false, error: { kind } },
        { loadWallet, loadOrders },
      ),
    );
    expect(screen.queryByText('Balance')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    expect(loadWallet).not.toHaveBeenCalled();
    expect(loadOrders).not.toHaveBeenCalled();
  },
);

test('late wallet and history results cannot revive denied data, but explicit authorized reads recover under the same server denial', async () => {
  const staleWallet = Promise.withResolvers<AuthResult<WalletBalance>>();
  const staleOrders = Promise.withResolvers<AuthResult<StripeOrderPage>>();
  const loadWallet = vi
    .fn()
    .mockReturnValueOnce(staleWallet.promise)
    .mockResolvedValue({ ok: true, data: { ...wallet, balanceMicro: '2500000' } });
  const loadOrders = stripeActions().list;
  loadOrders
    .mockReturnValueOnce(staleOrders.promise)
    .mockResolvedValue({ ok: true, data: { ...orders, items: [{ ...stripeOrder, id: '322' }] } });
  const view = render(
    display({ ok: true, data: wallet }, { ok: true, data: orders }, { loadWallet, loadOrders }),
  );
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  expect(loadOrders).toHaveBeenCalledOnce();
  const deniedWallet: AuthResult<WalletBalance> = { ok: false, error: { kind: 'forbidden' } };
  const deniedOrders: AuthResult<StripeOrderPage> = { ok: false, error: { kind: 'forbidden' } };
  const denied = () => display(deniedWallet, deniedOrders, { loadWallet, loadOrders });
  view.rerender(denied());
  await act(async () => {
    staleWallet.resolve({ ok: true, data: { ...wallet, balanceMicro: '999990000' } });
    staleOrders.resolve({ ok: true, data: { ...orders, items: [{ ...stripeOrder, id: '999' }] } });
    await Promise.all([staleWallet.promise, staleOrders.promise]);
  });
  expect(screen.queryByText('Balance')).not.toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  expect(loadOrders).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await screen.findByText('322');
  expect(screen.getByText('Balance').parentElement).toHaveTextContent('250.0000 Credits');
  view.rerender(denied());
  expect(screen.getByText('322')).toBeVisible();
  expect(screen.queryByText('999')).not.toBeInTheDocument();
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledTimes(3));
  expect(loadOrders).toHaveBeenCalledTimes(3);
});

test('server network and manual timeout failures retain still-authorized wallet and history with feedback', async () => {
  const loadWallet = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  const loadOrders = stripeActions().list;
  loadOrders.mockResolvedValue({ ok: false, error: { kind: 'timeout' } });
  const view = render(
    display({ ok: true, data: wallet }, { ok: true, data: orders }, { loadWallet, loadOrders }),
  );
  view.rerender(
    display(
      { ok: false, error: { kind: 'network' } },
      { ok: false, error: { kind: 'network' } },
      { loadWallet, loadOrders },
    ),
  );
  expect(screen.getByText('Balance')).toBeVisible();
  expect(screen.getByText('321')).toBeVisible();
  expect(screen.getAllByRole('alert')).toHaveLength(2);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh order' })).toBeEnabled());
  expect(screen.getByText('Balance')).toBeVisible();
  expect(screen.getByText('321')).toBeVisible();
  expect(screen.getAllByRole('alert')).toHaveLength(2);
});

test('failed explicit recovery and later server network errors never resume denied automatic reads', async () => {
  const loadWallet = vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } });
  const loadOrders = stripeActions().list;
  loadOrders.mockResolvedValue({ ok: false, error: { kind: 'network' } });
  const view = render(
    display(
      { ok: false, error: { kind: 'forbidden' } },
      { ok: false, error: { kind: 'forbidden' } },
      { loadWallet, loadOrders },
    ),
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await waitFor(() => expect(screen.getByRole('button', { name: 'Refresh order' })).toBeEnabled());
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  expect(loadOrders).toHaveBeenCalledOnce();
  view.rerender(
    display(
      { ok: false, error: { kind: 'network' } },
      { ok: false, error: { kind: 'network' } },
      { loadWallet, loadOrders },
    ),
  );
  fireEvent(window, new Event('focus'));
  fireEvent(document, new Event('visibilitychange'));
  await waitFor(() => expect(loadWallet).toHaveBeenCalledOnce());
  expect(loadOrders).toHaveBeenCalledOnce();
  expect(screen.queryByText('Balance')).not.toBeInTheDocument();
  expect(screen.queryByRole('table')).not.toBeInTheDocument();
});
