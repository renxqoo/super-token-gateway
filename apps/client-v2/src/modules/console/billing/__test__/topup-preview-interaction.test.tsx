import { onlineManager } from '@tanstack/react-query';
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type { ReactNode } from 'react';
import { AccountQueryProvider, useAccountQueryScope, accountQueryKey } from '../../../../lib/query';
import { useTopupPreview } from '../use-topup-preview';
import { previewData } from '../testing';
import { previewQueryKey } from '../preview-query';
import type { PayCurrency } from '../payment-contract';

beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});
const owner = { id: '42', issuer: 'https://core.example' };
function display(amount: string | null = '1000', mode: 'preset' | 'custom' = 'custom') {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((_url, init) => {
    const input = JSON.parse(typeof init?.body === 'string' ? init.body : '');
    return Promise.resolve(Response.json({ ok: true, data: previewData(input) }));
  });
  vi.stubGlobal('fetch', fetcher);
  const input = {
    amountUsdCents: amount,
    rawAmount: amount ?? '',
    amountMode: mode,
    payCurrency: 'usdttrc20' as PayCurrency,
    source: { stripe: {}, nowpayments: {} },
    paused: false,
    stripeEnabled: true,
    nowEnabled: true,
  };
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function wrapper({ children }: { children: ReactNode }) {
    return <AccountQueryProvider source={source}>{children}</AccountQueryProvider>;
  }
  const view = renderHook(
    (props) => ({ preview: useTopupPreview(props), scope: useAccountQueryScope() }),
    { initialProps: input, wrapper },
  );
  return {
    ...view,
    input,
    fetcher,
    wrapper,
    requests: () =>
      fetcher.mock.calls.map(([, init]) =>
        JSON.parse(typeof init?.body === 'string' ? init.body : ''),
      ),
  };
}
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}
async function settle() {
  await advance(1);
}

test('continuous custom typing requests only the final amount after input stops', async () => {
  const f = display();
  await advance(80);
  f.rerender({ ...f.input, amountUsdCents: '2000' });
  await advance(80);
  f.rerender({ ...f.input, amountUsdCents: '5000' });
  await advance(299);
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(f.result.current.preview.stripeFetching).toBe(false);
  await advance(1);
  expect(f.requests()).toEqual([
    { amountUsdCents: '5000', payCurrency: 'usdttrc20', providers: ['stripe'] },
    { amountUsdCents: '5000', payCurrency: 'usdttrc20', providers: ['nowpayments'] },
  ]);
  await advance(40);
  f.rerender({ ...f.input, amountUsdCents: '10000' });
  expect(f.result.current.preview.stripe).toBeNull();
  await advance(299);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  await advance(1);
  expect(f.requests().map((value) => value.amountUsdCents)).toEqual([
    '5000',
    '5000',
    '10000',
    '10000',
  ]);
  await settle();
  expect(f.result.current.preview.stripe).toMatchObject({
    ok: true,
    data: { amountUsdCents: '10000' },
  });
});

test('preset selection fetches immediately and revisiting an amount never reuses its old quote', async () => {
  const f = display(null, 'preset');
  f.rerender({ ...f.input, amountUsdCents: '1000' });
  await settle();
  expect(f.requests()).toHaveLength(2);
  f.rerender({ ...f.input, amountUsdCents: '2000' });
  await settle();
  expect(f.requests()).toHaveLength(4);
  f.fetcher.mockReturnValue(new Promise(() => {}));
  f.rerender({ ...f.input, amountUsdCents: '1000' });
  expect(f.result.current.preview.stripe).toBeNull();
  await settle();
  expect(f.requests()).toHaveLength(6);
  expect(f.result.current.preview.stripe).toBeNull();
});

test('an unchanged canonical amount does not open another input window or refetch', async () => {
  const f = display();
  await advance(300);
  await settle();
  f.rerender({ ...f.input });
  await advance(1000);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
});

test('a new amount cancels slow reads immediately and starts independently without waiting for an old response', async () => {
  const f = display();
  const slow = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValueOnce(slow.promise);
  await advance(300);
  const signal = f.fetcher.mock.calls[0][1]?.signal;
  f.rerender({ ...f.input, amountUsdCents: '2000' });
  expect(signal?.aborted).toBe(true);
  expect(f.result.current.preview.stripe).toBeNull();
  await advance(300);
  await settle();
  expect(f.requests().map((value) => value.amountUsdCents)).toEqual([
    '1000',
    '1000',
    '2000',
    '2000',
  ]);
  expect(f.result.current.preview.stripe).toMatchObject({
    ok: true,
    data: { amountUsdCents: '2000' },
  });
  act(() => {
    slow.resolve(
      Response.json({
        ok: true,
        data: previewData({ amountUsdCents: '1000', payCurrency: 'usdttrc20' }),
      }),
    );
  });
  expect(f.result.current.preview.stripe).toMatchObject({
    ok: true,
    data: { amountUsdCents: '2000' },
  });
});

test.each([null, '', '0', '-1', '1e2'])(
  'idle amount %s cannot fetch even through manual refresh',
  async (amount) => {
    const f = display(amount);
    act(() => f.result.current.preview.refresh());
    await advance(1000);
    expect(f.fetcher).not.toHaveBeenCalled();
    expect(f.result.current.preview.pending).toBe(false);
    expect(f.result.current.preview.stripe).toBeNull();
  },
);

test('pausing cancels in-flight reads and manual refresh cannot bypass the pause', async () => {
  const f = display();
  f.fetcher.mockReturnValue(new Promise(() => {}));
  await advance(300);
  f.rerender({ ...f.input, paused: true });
  expect(f.fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
  act(() => f.result.current.preview.refresh());
  await advance(1000);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  f.rerender(f.input);
  await advance(1);
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});

test('a finished payment preparation does not leave its disabled quote in the cache', async () => {
  const f = display('1000', 'preset');
  await settle();
  f.rerender({ ...f.input, paused: true });
  const request = {
    amountUsdCents: '1000',
    payCurrency: 'usdttrc20' as const,
    providers: ['stripe' as const],
  };
  let result: Awaited<ReturnType<typeof f.result.current.preview.prepare>> | undefined;
  await act(async () => {
    result = await f.result.current.preview.prepare(request);
  });
  expect(result).toMatchObject({ ok: true });
  const key = accountQueryKey(
    f.result.current.scope.epoch,
    previewQueryKey(owner, 'stripe', request),
  );
  expect(f.result.current.scope.client.getQueryCache().findAll({ queryKey: key })).toHaveLength(0);
});

test('a duplicate payment preparation cannot cancel the first quote', async () => {
  const f = display('1000', 'preset');
  await settle();
  f.rerender({ ...f.input, paused: true });
  const pending = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValue(pending.promise);
  const request = {
    amountUsdCents: '1000',
    payCurrency: 'usdttrc20' as const,
    providers: ['stripe' as const],
  };
  let first: ReturnType<typeof f.result.current.preview.prepare> | undefined;
  act(() => {
    first = f.result.current.preview.prepare(request);
  });
  await settle();
  expect(f.fetcher).toHaveBeenCalledTimes(3);
  const signal = f.fetcher.mock.calls.at(-1)?.[1]?.signal;
  await expect(f.result.current.preview.prepare(request)).resolves.toMatchObject({
    ok: false,
    error: { kind: 'aborted' },
  });
  expect(signal?.aborted).toBe(false);
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: previewData(request) }));
    await pending.promise;
  });
  await expect(first).resolves.toMatchObject({ ok: true });
});

test('unmount clears the pending custom preview and cancels the last subscriber without a timer', async () => {
  const f = display();
  await advance(80);
  f.unmount();
  await advance(1000);
  expect(f.fetcher).not.toHaveBeenCalled();
  expect(vi.getTimerCount()).toBe(0);
});

test('one subscriber leaving does not cancel another subscriber using the same in-flight quote', async () => {
  const input = {
    amountUsdCents: '1000',
    rawAmount: '10',
    amountMode: 'custom' as const,
    payCurrency: 'usdttrc20' as const,
    source: { stripe: {}, nowpayments: {} },
    paused: false,
    stripeEnabled: true,
    nowEnabled: true,
  };
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(new Promise(() => {}));
  vi.stubGlobal('fetch', fetcher);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function Subscriber() {
    useTopupPreview(input);
    return null;
  }
  function content(second: boolean) {
    return (
      <AccountQueryProvider source={source}>
        <Subscriber key="first" />
        {second && <Subscriber key="second" />}
      </AccountQueryProvider>
    );
  }
  const view = render(content(true));
  await advance(300);
  expect(fetcher).toHaveBeenCalledTimes(2);
  view.rerender(content(false));
  expect(fetcher.mock.calls.every(([, init]) => !init?.signal?.aborted)).toBe(true);
  view.unmount();
  expect(fetcher.mock.calls.every(([, init]) => init?.signal?.aborted)).toBe(true);
});

test('network changes fetch only NOWPayments and preserve the independently successful Stripe quote', async () => {
  const f = display();
  await advance(300);
  await settle();
  f.rerender({ ...f.input, payCurrency: 'usdcsol' });
  await settle();
  expect(f.requests().map((value) => value.providers)).toEqual([
    ['stripe'],
    ['nowpayments'],
    ['nowpayments'],
  ]);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true, data: { provider: 'stripe' } });
  expect(f.requests().at(-1).payCurrency).toBe('usdcsol');
});

test('quick network A to B to A cannot reuse the earlier payable NOW quote', async () => {
  const f = display('1000', 'preset');
  await settle();
  expect(f.result.current.preview.nowpayments?.ok).toBe(true);
  f.rerender({ ...f.input, payCurrency: 'usdcsol' });
  await settle();
  f.fetcher.mockReturnValue(new Promise(() => {}));
  f.rerender(f.input);
  expect(f.result.current.preview.nowpayments).toBeNull();
  await settle();
  expect(f.result.current.preview.nowpayments).toBeNull();
  expect(f.result.current.preview.stripe?.ok).toBe(true);
  expect(f.requests().map((value) => value.providers)).toEqual([
    ['stripe'],
    ['nowpayments'],
    ['nowpayments'],
    ['nowpayments'],
  ]);
});

test('an explicit same-amount refresh discards the previous quote before its replacement resolves', async () => {
  const f = display();
  await advance(300);
  await settle();
  const stale = f.result.current.preview.stripe;
  expect(stale?.ok).toBe(true);
  f.fetcher.mockReturnValue(new Promise(() => {}));
  act(() => f.result.current.preview.refresh());
  await settle();
  const keyPrefix = accountQueryKey(
    f.result.current.scope.epoch,
    previewQueryKey(owner, 'stripe', { amountUsdCents: '1000', payCurrency: 'usdttrc20' }),
  );
  const active = f.result.current.scope.client
    .getQueryCache()
    .findAll({ queryKey: keyPrefix })
    .filter((query) => query.isActive());
  expect(active).toHaveLength(1);
  expect(active[0].state.data).toBeUndefined();
  expect(f.result.current.preview.stripe).toBeNull();
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});

test('invalid input followed by the same valid amount starts a fresh delay', async () => {
  const f = display();
  await advance(300);
  await settle();
  f.rerender({ ...f.input, amountUsdCents: null });
  f.rerender(f.input);
  expect(f.result.current.preview.stripe).toBeNull();
  await advance(300);
  await settle();
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
  expect(f.fetcher).toHaveBeenCalledTimes(4);
});

test('a delayed same-key origin denial cannot revive the old payable quote after refresh', async () => {
  const f = display();
  await advance(300);
  await settle();
  const pending = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValue(pending.promise);
  act(() => f.result.current.preview.refresh());
  await settle();
  expect(f.result.current.preview.stripe).toBeNull();
  await act(async () => {
    pending.resolve(
      Response.json(
        { ok: false, error: { kind: 'forbidden', upstreamCode: 'origin_denied' } },
        { status: 403 },
      ),
    );
    await pending.promise;
  });
  await settle();
  expect(f.result.current.preview.stripe).toMatchObject({
    ok: false,
    error: { upstreamCode: 'origin_denied' },
  });
  expect(f.result.current.scope.enabled).toBe(true);
});

test('explicit payment preparation while offline fails immediately instead of queuing a quote for reconnection', async () => {
  const f = display();
  onlineManager.setOnline(false);
  await expect(
    f.result.current.preview.prepare({
      amountUsdCents: '1000',
      payCurrency: 'usdttrc20',
      providers: ['stripe'],
    }),
  ).resolves.toMatchObject({ ok: false, error: { kind: 'network' } });
  expect(f.fetcher).not.toHaveBeenCalled();
  f.unmount();
  onlineManager.setOnline(true);
  await advance(1000);
  expect(f.fetcher).not.toHaveBeenCalled();
});
