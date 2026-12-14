import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, test } from 'vitest';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { accountQueryKey } from '../../../../lib/query';
import { walletQueryKey } from '../cache';
import { notifyStripeAttemptResult } from '../stripe-attempt-events';
import { StripeReturnReceipt } from '../stripe-return-receipt';
import {
  beginStripeAttempt,
  recordStripeOrder,
  saveStripeAttempt,
  stripeAttemptScope,
} from '../stripe-attempt-storage';
import { advance, fetcher, fixture, owner, requestUrl } from './order-query-fixture';
import type { StripeOrder } from '../stripe-contract';
import { stripeOrder } from './stripe-ui-fixtures';

const scope = stripeAttemptScope(owner);
const tradeNo = 'ref_opaque_42';
const exact = { ...stripeOrder, userId: owner.id, tradeNo, status: 'success' as const };
beforeEach(() => sessionStorage.clear());

function content(showDetails: boolean) {
  return (
    <ConsoleTestProvider>
      <StripeReturnReceipt scope={scope} showDetails={showDetails} />
    </ConsoleTestProvider>
  );
}

function mount(showDetails = true) {
  const f = fixture();
  const view = render(content(showDetails), { wrapper: f.Provider });
  return { ...f, showDetails: (visible: boolean) => view.rerender(content(visible)) };
}

function remember() {
  const token = beginStripeAttempt(scope);
  if (!token || !recordStripeOrder(scope, token, { tradeNo }))
    throw new Error('Missing test receipt');
}

function respond(items: StripeOrder[]) {
  fetcher.mockImplementation(() =>
    Promise.resolve(
      Response.json({ ok: true, data: { page: 1, size: 20, total: items.length, items } }),
    ),
  );
}

test('return refreshes the wallet only for a matching Stripe order with authoritative credits', async () => {
  remember();
  respond([
    { ...exact, tradeNo: `${tradeNo}-other`, id: '21', creditMicro: '99999999' },
    { ...exact, paymentProvider: 'nowpayments', id: '22', creditMicro: '88888888' },
  ]);
  const f = mount();
  const wallet = accountQueryKey(f.scope().epoch, walletQueryKey(owner));
  f.scope().client.setQueryData(wallet, { data: { balanceMicro: '2' } });
  await advance(1);
  const [first] = fetcher.mock.calls;
  const url = new URL(requestUrl(first[0]), 'https://oneaster.test');
  expect(url.searchParams.get('keyword')).toBe(tradeNo);
  expect(new Headers(first[1]?.headers).get('X-OneAster-Owner')).toBe(owner.id);
  expect(screen.getByRole('status')).toHaveTextContent('We are checking the original order');
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(false);
  respond([{ ...exact, creditMicro: null }]);
  await advance(5000);
  expect(screen.getByRole('status')).toHaveTextContent('Provider completed');
  expect(screen.getByRole('status')).toHaveTextContent('Credits · -');
  const completedReads = fetcher.mock.calls.length;
  await advance(15000);
  fireEvent.focus(window);
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(completedReads);
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(false);
  respond([{ ...exact, creditMicro: '345678' }]);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await advance(1);
  expect(screen.getByRole('status')).toHaveTextContent('Credited');
  expect(screen.getByRole('status')).toHaveTextContent('34.5678');
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(true);
  const reads = fetcher.mock.calls.length;
  await advance(125000);
  expect(fetcher).toHaveBeenCalledTimes(reads);
  fireEvent.click(screen.getByRole('button', { name: 'Handle later' }));
  expect(screen.queryByRole('region', { name: 'Order details' })).toBeNull();
});

test('a hidden topup receipt still reconciles exact credits and the history receipt can be opened and hidden', async () => {
  remember();
  respond([{ ...exact, status: 'pending', creditMicro: null }]);
  const f = mount(false);
  const wallet = accountQueryKey(f.scope().epoch, walletQueryKey(owner));
  f.scope().client.setQueryData(wallet, { data: { balanceMicro: '2' } });
  await advance(1);
  const [request] = fetcher.mock.calls;
  expect(new URL(requestUrl(request[0]), 'https://oneaster.test').searchParams.get('keyword')).toBe(
    tradeNo,
  );
  expect(screen.queryByText(tradeNo)).not.toBeInTheDocument();
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(false);
  respond([{ ...exact, creditMicro: '345678' }]);
  await advance(5000);
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(true);
  expect(screen.queryByRole('region', { name: 'Order details' })).not.toBeInTheDocument();
  f.showDetails(true);
  expect(screen.getByRole('status')).toHaveTextContent('Credited');
  expect(screen.getByRole('status')).toHaveTextContent('34.5678');
  f.showDetails(false);
  expect(screen.queryByRole('region', { name: 'Order details' })).not.toBeInTheDocument();
});

test('a hidden topup receipt keeps a denied order lookup out of the topup form', async () => {
  remember();
  fetcher.mockResolvedValue(
    Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }),
  );
  const f = mount(false);
  await advance(1);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  f.showDetails(true);
  expect(screen.getByRole('alert')).toBeInTheDocument();
  expect(screen.queryByText(tradeNo)).not.toBeInTheDocument();
});

test('a return shows the accepted charge and fractional estimate separately from the provider credit status', async () => {
  sessionStorage.setItem(
    scope,
    JSON.stringify({
      attempted: true,
      tradeNo,
      quote: { payUsdCents: '650', expectedCredits: '537.6250' },
    }),
  );
  respond([{ ...exact, creditMicro: null }]);
  const f = mount();
  const wallet = accountQueryKey(f.scope().epoch, walletQueryKey(owner));
  f.scope().client.setQueryData(wallet, { data: { balanceMicro: '2' } });
  await advance(1);
  expect(screen.getByRole('region', { name: 'Order details' })).toHaveTextContent(
    'Principal $6.50 · Expected 537.625 credits',
  );
  expect(screen.getByRole('status')).toHaveTextContent('Credits · -');
  expect(f.scope().client.getQueryState(wallet)?.isInvalidated).toBe(false);
});

test('a damaged local estimate leaves the precise order lookup available', async () => {
  sessionStorage.setItem(
    scope,
    JSON.stringify({
      attempted: true,
      tradeNo,
      quote: { payUsdCents: '650', expectedCredits: 'NaN' },
    }),
  );
  respond([{ ...exact, status: 'failed' }]);
  mount();
  await advance(1);
  expect(screen.getByRole('status')).toHaveTextContent('Failed');
  expect(screen.getByRole('region', { name: 'Order details' })).not.toHaveTextContent('Expected');
});

test('anonymous historical attempts and an account change never trigger a search for another owner', async () => {
  saveStripeAttempt(scope, true);
  const f = mount();
  await advance(10);
  expect(screen.queryByRole('region', { name: 'Order details' })).toBeNull();
  expect(fetcher).not.toHaveBeenCalled();
  remember();
  act(() =>
    f.change({
      status: 'authenticated',
      owner: { ...owner, issuer: 'https://another.example' },
      revision: 1,
    }),
  );
  fireEvent.focus(window);
  await advance(5000);
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.queryByRole('region', { name: 'Order details' })).toBeNull();
});

test('a missing exact order has bounded polling and can be checked manually after the deadline', async () => {
  remember();
  respond([]);
  mount();
  await advance(120001);
  const reads = fetcher.mock.calls.length;
  expect(reads).toBeGreaterThan(1);
  await advance(60000);
  expect(fetcher).toHaveBeenCalledTimes(reads);
  respond([{ ...exact, status: 'failed', creditMicro: null }]);
  fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
  await advance(1);
  expect(screen.getByRole('status')).toHaveTextContent('Failed');
});

test.each(['forbidden', 'session-changed'] as const)(
  'the receipt and order number disappear after %s',
  async (kind) => {
    remember();
    respond([{ ...exact, creditMicro: null }]);
    mount();
    await advance(1);
    expect(screen.getByRole('status')).toHaveTextContent('Provider completed');
    fetcher.mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind } }, { status: 403 })),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh order' }));
    await advance(1);
    expect(screen.queryByRole('region', { name: 'Order details' })).toBeNull();
    expect(screen.queryByText(tradeNo)).toBeNull();
    const reads = fetcher.mock.calls.length;
    await advance(10000);
    expect(fetcher).toHaveBeenCalledTimes(reads);
  },
);

test('an originally focused tab removes the previous credited receipt when a new attempt returns no order number', async () => {
  remember();
  respond([{ ...exact, creditMicro: '345678' }]);
  mount();
  await advance(1);
  expect(screen.getByRole('status')).toHaveTextContent('Credited');
  act(() => {
    const current = beginStripeAttempt(scope);
    expect(current).toBeTruthy();
    notifyStripeAttemptResult(scope);
  });
  await advance(1);
  expect(screen.queryByRole('region', { name: 'Order details' })).toBeNull();
});
