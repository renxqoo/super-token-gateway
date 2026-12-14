import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, test } from 'vitest';
import { accountQueryKey } from '../../../../lib/query';
import { useWalletQuery } from '../query';
import { invalidateWallet, walletQueryKey } from '../cache';
import {
  fixture,
  advance,
  fetcher,
  owner,
  order,
  history,
  requestUrl,
} from './order-query-fixture';

import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { PaymentOrderPage } from '../payment-order-page';
import { History } from './payment-command-query-fixture';
import { capabilities } from './payment-fixtures';

function Balance({ name }: { name: string }) {
  const query = useWalletQuery();
  return <output data-testid={name}>{query.data?.balanceMicro ?? 'empty'}</output>;
}

test('confirmed credit cancels an uncached older wallet read and both consumers receive the post-write balance', async () => {
  const f = fixture();
  const old = Promise.withResolvers<Response>();
  fetcher
    .mockReturnValueOnce(old.promise)
    .mockImplementation(() =>
      Promise.resolve(
        Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '25000' } }),
      ),
    );
  render(
    <f.Provider>
      <Balance name="wallet" />
      <Balance name="overview" />
    </f.Provider>,
  );
  await advance(1);
  expect(fetcher).toHaveBeenCalledOnce();
  const oldSignal = fetcher.mock.calls[0][1]?.signal;
  const scope = f.scope();
  const unrelated = [
    accountQueryKey(scope.epoch, walletQueryKey({ ...owner, issuer: 'https://other.example' })),
    accountQueryKey(scope.epoch, walletQueryKey({ ...owner, id: '43' })),
    accountQueryKey(scope.epoch + 1, walletQueryKey(owner)),
    accountQueryKey(scope.epoch, ['account', owner.issuer, owner.id, 'analytics']),
  ];
  for (const key of unrelated) scope.client.setQueryData(key, 'retained');
  let confirmed: Promise<void> | undefined;
  act(() => {
    confirmed = invalidateWallet(scope);
  });
  await advance(1);
  expect(oldSignal?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(screen.getByTestId('wallet')).toHaveTextContent('25000');
  expect(screen.getByTestId('overview')).toHaveTextContent('25000');
  await confirmed;
  old.resolve(Response.json({ ok: true, data: { userId: owner.id, balanceMicro: '10000' } }));
  await advance(1);
  expect(screen.getByTestId('wallet')).toHaveTextContent('25000');
  for (const key of unrelated) {
    expect(scope.client.getQueryData(key)).toBe('retained');
    expect(scope.client.getQueryState(key)?.isInvalidated).toBe(false);
  }
});

test('confirmed credit makes an inactive wallet stale without making an HTTP request', async () => {
  const f = fixture();
  const view = render(<f.Provider>{null}</f.Provider>);
  const scope = f.scope();
  const key = accountQueryKey(scope.epoch, walletQueryKey(owner));
  scope.client.setQueryData(key, { data: { userId: owner.id, balanceMicro: '10000' } });
  await act(async () => invalidateWallet(scope));
  expect(fetcher).not.toHaveBeenCalled();
  expect(scope.client.getQueryState(key)?.isInvalidated).toBe(true);
  view.unmount();
});

test('Core confirmed payment credit refreshes the shared wallet and both order histories through the real order page', async () => {
  const f = fixture();
  const first = { owner, result: { ok: true as const, data: order }, dataUpdatedAt: Date.now() };
  const wallet = {
    owner,
    result: { ok: true as const, data: { userId: owner.id, balanceMicro: '10000' } },
    dataUpdatedAt: Date.now(),
  };
  fetcher.mockImplementation((url) => {
    const path = requestUrl(url);
    let data;
    if (path.includes('/nowpayments/orders/')) {
      data = { ...order, state: 'paid', creditMicro: '15000', creditedCredits: '1.5000' };
    } else if (path.includes('/billing/orders?')) {
      data = { ...history.result.data, items: [{ ...history.result.data.items[0], id: '322' }] };
    } else {
      data = { userId: owner.id, balanceMicro: '25000' };
    }
    return Promise.resolve(Response.json({ ok: true, data }));
  });
  render(
    <f.Provider>
      <ConsoleTestProvider>
        <Balance name="shared-wallet" />
        <History name="history-one" initial={history.result.data} />
        <History name="history-two" initial={history.result.data} />
        <PaymentOrderPage
          id={order.id}
          initial={first}
          initialWallet={wallet}
          capabilities={{
            owner,
            result: { ok: true, data: capabilities },
            dataUpdatedAt: Date.now(),
          }}
        />
      </ConsoleTestProvider>
    </f.Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await advance(1);
  await advance(1);
  expect(screen.getByTestId('shared-wallet')).toHaveTextContent('25000');
  expect(screen.getByText('2.5000')).toBeVisible();
  expect(screen.getByTestId('history-one')).toHaveTextContent('322');
  expect(screen.getByTestId('history-two')).toHaveTextContent('322');
  expect(fetcher.mock.calls.filter(([url]) => requestUrl(url).includes('/wallet'))).toHaveLength(1);
  expect(
    fetcher.mock.calls.filter(([url]) => requestUrl(url).includes('/billing/orders?')),
  ).toHaveLength(1);
});
