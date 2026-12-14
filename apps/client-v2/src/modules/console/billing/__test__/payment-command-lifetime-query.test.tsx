import { act, screen } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import { accountQueryKey } from '../../../../lib/query';
import { topupOrdersQueryKey } from '../order-query';
import { readStripeReceipt, stripeAttemptScope } from '../stripe-attempt-storage';
import { display, start, reads } from './payment-command-query-fixture';
import { advance, fetcher, owner, history, order, requestUrl } from './order-query-fixture';
import { createdCheckout } from './stripe-ui-fixtures';

vi.mock('../../account', () => ({
  useConsoleAccount: () => ({ id: '9007199254740993', issuer: 'https://core.example' }),
  useConsoleErrorRecovery: vi.fn(),
}));
beforeEach(() => sessionStorage.clear());

test.each([
  ['stripe', 'success'],
  ['nowpayments', 'success'],
  ['stripe', 'unknown'],
  ['nowpayments', 'unknown'],
  ['stripe', 'changed scope'],
  ['nowpayments', 'changed scope'],
] as const)(
  '%s after the command component unmounts handles %s without losing confirmed shared updates or reviving UI callbacks',
  async (provider, outcome) => {
    const f = display({ initial: history.result.data });
    const nowResult = Promise.withResolvers<Awaited<ReturnType<typeof f.now>>>();
    const stripeResult = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe>>>();
    f.now.mockReturnValue(nowResult.promise);
    f.stripe.mockReturnValue(stripeResult.promise);
    const normal = fetcher.getMockImplementation();
    fetcher.mockImplementation((url, init) => {
      if (requestUrl(url).includes('/billing/orders?'))
        return Promise.resolve(
          Response.json({
            ok: true,
            data: {
              ...history.result.data,
              items: [{ ...history.result.data.items[0], id: '322' }],
            },
          }),
        );
      if (!normal) throw new Error('Missing fixture');
      return normal(url, init);
    });
    await start(provider);
    expect(provider === 'stripe' ? f.stripe : f.now).toHaveBeenCalledOnce();
    f.rerender(f.content(false));
    if (outcome === 'changed scope')
      act(() => f.change({ status: 'authenticated', owner, revision: 1 }));
    await advance(1);
    const before = reads('/billing/orders?').length;
    const walletBefore = reads('/wallet').length;
    act(() => {
      nowResult.resolve(
        outcome === 'unknown'
          ? { ok: false, error: { kind: 'timeout' } }
          : { ok: true, data: { order, reused: false } },
      );
      stripeResult.resolve(
        outcome === 'unknown'
          ? { ok: false, error: { kind: 'timeout' } }
          : { ok: true, data: createdCheckout(20) },
      );
    });
    await advance(1);
    expect(reads('/billing/orders?')).toHaveLength(before + (outcome === 'success' ? 1 : 0));
    if (outcome === 'success') {
      expect(screen.getByTestId('history-one')).toHaveTextContent('322');
      expect(screen.getByTestId('history-two')).toHaveTextContent('322');
    }
    expect(reads('/wallet')).toHaveLength(walletBefore);
    if (provider === 'stripe')
      expect(readStripeReceipt(stripeAttemptScope(owner))).toEqual(
        outcome === 'success'
          ? {
              tradeNo: createdCheckout(20).tradeNo,
              quote: { payUsdCents: '2000', expectedCredits: '2000.0000' },
            }
          : null,
      );
    expect(f.popup.replace).not.toHaveBeenCalled();
    expect(f.popup.close).toHaveBeenCalled();
    expect(screen.queryByRole('button', { name: /Visa/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(provider === 'stripe' ? f.stripe : f.now).toHaveBeenCalledOnce();
  },
);

test.each(['stripe', 'nowpayments'] as const)(
  '%s confirmed after all resource consumers leave only makes the original cached history stale',
  async (provider) => {
    const f = display({ initial: history.result.data });
    const nowResult = Promise.withResolvers<Awaited<ReturnType<typeof f.now>>>();
    const stripeResult = Promise.withResolvers<Awaited<ReturnType<typeof f.stripe>>>();
    f.now.mockReturnValue(nowResult.promise);
    f.stripe.mockReturnValue(stripeResult.promise);
    await start(provider);
    const scope = f.scope();
    const key = accountQueryKey(scope.epoch, topupOrdersQueryKey(owner, { page: 1, size: 20 }));
    f.rerender(<f.Provider>{null}</f.Provider>);
    await advance(1);
    expect(scope.client.getQueryState(key)?.isInvalidated).toBe(false);
    const before = fetcher.mock.calls.length;
    act(() => {
      nowResult.resolve({ ok: true, data: { order, reused: false } });
      stripeResult.resolve({ ok: true, data: createdCheckout(20) });
    });
    await advance(1);
    expect(scope.client.getQueryState(key)?.isInvalidated).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(before);
    expect(f.popup.replace).not.toHaveBeenCalled();
  },
);
