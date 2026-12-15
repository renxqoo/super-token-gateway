import { act, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { accountQueryKey } from '../../../../lib/query';
import { topupOrdersQueryKey, paymentOrderQueryKey } from '../order-query';
import { readPaymentIntent, paymentIntentScope } from '../payment-intent-storage';
import { hasStripeAttempt, stripeAttemptScope } from '../stripe-attempt-storage';
import { display, start, reads } from './payment-command-query-fixture';
import { advance, fetcher, owner, history, order, requestUrl } from './order-query-fixture';
import { stripeCheckout, createdCheckout } from './stripe-ui-fixtures';
import { previewData } from '../testing';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'https://core.example' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => sessionStorage.clear());

test.each(['stripe', 'nowpayments'] as const)(
  '%s confirmed create cancels an uncached earlier history read and refreshes both consumers without touching the wallet or another scope',
  async (provider) => {
    const old = Promise.withResolvers<Response>();
    const newer = {
      ...history.result.data,
      items: [{ ...history.result.data.items[0], id: '322' }],
    };
    const f = display({
      detail: true,
      unrelatedDetail: true,
      historyRead: () =>
        reads('/billing/orders?').length === 1
          ? old.promise
          : Promise.resolve(Response.json({ ok: true, data: newer })),
    });
    await advance(1);
    const signal = reads('/billing/orders?')[0][1]?.signal;
    const scope = f.scope();
    const unrelated = [
      accountQueryKey(
        scope.epoch,
        topupOrdersQueryKey({ ...owner, id: '43' }, { page: 1, size: 20 }),
      ),
      accountQueryKey(
        scope.epoch,
        topupOrdersQueryKey({ ...owner, issuer: 'https://other.example' }, { page: 1, size: 20 }),
      ),
      accountQueryKey(scope.epoch + 1, topupOrdersQueryKey(owner, { page: 1, size: 20 })),
    ];
    const unrelatedDetailKey = accountQueryKey(
      scope.epoch,
      paymentOrderQueryKey(owner, '123e4567-e89b-42d3-a456-426614174001'),
    );
    const unrelatedDetail = scope.client.getQueryData(unrelatedDetailKey);
    for (const key of unrelated) scope.client.setQueryData(key, { data: 'retained' });
    const inactive = accountQueryKey(
      scope.epoch,
      topupOrdersQueryKey(owner, { page: 2, size: 20 }),
    );
    scope.client.setQueryData(inactive, 'old page');
    await start(provider);
    expect(provider === 'stripe' ? f.stripe : f.now).toHaveBeenCalledOnce();
    expect(signal?.aborted).toBe(true);
    expect(reads('/billing/orders?')).toHaveLength(2);
    expect(screen.getByTestId('history-one')).toHaveTextContent('322');
    expect(screen.getByTestId('history-two')).toHaveTextContent('322');
    expect(reads('/wallet')).toHaveLength(0);
    expect(reads('/nowpayments/orders/')).toHaveLength(provider === 'stripe' ? 0 : 1);
    expect(reads('/nowpayments/orders/123e4567-e89b-42d3-a456-426614174001')).toHaveLength(0);
    expect(scope.client.getQueryState(inactive)?.isInvalidated).toBe(true);
    for (const key of unrelated) {
      expect(scope.client.getQueryData(key)).toEqual({ data: 'retained' });
      expect(scope.client.getQueryState(key)?.isInvalidated).toBe(false);
    }
    expect(scope.client.getQueryData(unrelatedDetailKey)).toEqual(unrelatedDetail);
    expect(scope.client.getQueryState(unrelatedDetailKey)?.isInvalidated).toBe(false);
    old.resolve(Response.json({ ok: true, data: history.result.data }));
    await advance(1);
    expect(screen.getByTestId('history-one')).toHaveTextContent('322');
    expect(f.popup.replace).toHaveBeenCalledExactlyOnceWith(
      provider === 'stripe' ? stripeCheckout : order.checkoutUrl,
    );
  },
);

test.each(['terminal', 'deadline'] as const)(
  'NOW confirmed create refreshes active detail and history once after the %s and never restarts the stopped cycle',
  async (stopped) => {
    const first =
      stopped === 'terminal'
        ? {
            ...history.result.data,
            items: [{ ...history.result.data.items[0], status: 'success' as const }],
          }
        : history.result.data;
    const f = display({ initial: first, detail: true });
    if (stopped === 'terminal') {
      fetcher.mockImplementation((url) =>
        Promise.resolve(
          Response.json({
            ok: true,
            data: requestUrl(url).includes('nowpayments') ? { ...order, state: 'paid' } : first,
          }),
        ),
      );
      await advance(5001);
    } else await advance(120000);
    const normal = fetcher.getMockImplementation();
    fetcher.mockImplementation((url, init) => {
      if (requestUrl(url).includes('/billing/orders?'))
        return Promise.resolve(Response.json({ ok: true, data: history.result.data }));
      if (requestUrl(url).includes('/nowpayments/orders/'))
        return Promise.resolve(Response.json({ ok: true, data: { ...order, state: 'open' } }));
      if (requestUrl(url).endsWith('/preview'))
        return Promise.resolve(
          Response.json({
            ok: true,
            data: previewData(JSON.parse(typeof init?.body === 'string' ? init.body : '')),
          }),
        );
      if (!normal) throw new Error('Missing fixture');
      return normal(url, init);
    });
    const before = reads('/billing/orders?').length;
    const detailBefore = reads('/nowpayments/orders/').length;
    await start('nowpayments');
    expect(f.now).toHaveBeenCalledOnce();
    expect(reads('/billing/orders?')).toHaveLength(before + 1);
    expect(reads('/nowpayments/orders/')).toHaveLength(detailBefore + 1);
    expect(screen.getByTestId('detail-one')).toHaveTextContent('open');
    await advance(120000);
    expect(reads('/billing/orders?')).toHaveLength(before + 1);
    expect(reads('/nowpayments/orders/')).toHaveLength(detailBefore + 1);
  },
);

test.each([
  ['stripe', 'epoch'],
  ['nowpayments', 'epoch'],
  ['stripe', 'owner'],
  ['nowpayments', 'owner'],
  ['stripe', 'issuer'],
  ['nowpayments', 'issuer'],
] as const)(
  '%s late confirmed create cannot navigate, clear its recovery marker or refresh resources after an %s change',
  async (provider, boundary) => {
    const f = display({ initial: history.result.data });
    const result = Promise.withResolvers<Awaited<ReturnType<typeof f.now>>>();
    const stripeResult = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe>>>();
    f.now.mockReturnValue(result.promise);
    f.stripe.mockReturnValue(stripeResult.promise);
    await start(provider);
    let nextOwner = owner;
    if (boundary === 'owner') nextOwner = { ...owner, id: '43' };
    if (boundary === 'issuer') nextOwner = { ...owner, issuer: 'https://other.example' };
    act(() => f.change({ status: 'authenticated', owner: nextOwner, revision: 1 }));
    await advance(1);
    const walletBefore = reads('/wallet').length;
    const historyBefore = reads('/billing/orders?').length;
    act(() => {
      result.resolve({ ok: true, data: { order, reused: false } });
      stripeResult.resolve({ ok: true, data: createdCheckout(20) });
    });
    await advance(1);
    expect(f.popup.replace).not.toHaveBeenCalled();
    expect(reads('/wallet')).toHaveLength(walletBefore);
    expect(reads('/billing/orders?')).toHaveLength(historyBefore);
    if (provider === 'stripe') expect(hasStripeAttempt(stripeAttemptScope(owner))).toBe(true);
    else
      expect(readPaymentIntent(paymentIntentScope(owner))).toMatchObject({
        amountUsdCents: '2000',
        feeMode: 'deduct',
      });
  },
);

test('confirmed create keeps its checkout success when the subsequent order read fails and never resends the write', async () => {
  const f = display({ initial: history.result.data });
  const normal = fetcher.getMockImplementation();
  fetcher.mockImplementation((url, init) => {
    if (requestUrl(url).includes('/billing/orders?'))
      return Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }));
    if (!normal) throw new Error('Missing fixture');
    return normal(url, init);
  });
  await start('stripe');
  expect(f.popup.replace).toHaveBeenCalledExactlyOnceWith(stripeCheckout);
  await advance(1);
  expect(screen.getByTestId('history-one')).toHaveTextContent('network');
  expect(f.stripe).toHaveBeenCalledOnce();
  await advance(10000);
  expect(f.stripe).toHaveBeenCalledOnce();
});

test('starting a new session for the same account dismisses its previous Stripe quote without opening checkout', async () => {
  const f = display({ initial: history.result.data });
  f.stripe.mockResolvedValue({
    ok: true,
    data: createdCheckout(20, { expectedCredits: '1920.0000' }),
  });
  await start('stripe');
  expect(screen.getByRole('dialog', { name: 'Confirm and go to payment' })).toBeVisible();
  act(() => f.change({ status: 'authenticated', owner, revision: 1 }));
  await advance(1);
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  expect(f.popup.replace).not.toHaveBeenCalled();
  expect(f.stripe).toHaveBeenCalledOnce();
});
