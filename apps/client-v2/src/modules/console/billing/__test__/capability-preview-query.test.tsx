import { focusManager, onlineManager } from '@tanstack/react-query';
import { act, renderHook } from '@testing-library/react';
import { useMemo, type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  useAccountQueryScope,
} from '../../../../lib/query';
import { useStripeCapabilities } from '../capability-query';
import { useTopupCapabilities, useTopupQuote } from '../use-topup-capabilities';
import { capabilities as nowCapabilities } from './payment-fixtures';
import { useTopupPreview } from '../use-topup-preview';
import { previewData } from '../testing';
import { stripeCapabilities } from './stripe-ui-fixtures';

const owner = { id: '42', issuer: 'https://core.example' };
const initial = {
  owner,
  result: { ok: true as const, data: stripeCapabilities },
  dataUpdatedAt: Date.now(),
};
beforeEach(() => vi.useFakeTimers());
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
  onlineManager.setOnline(true);
  focusManager.setFocused(undefined);
});
function display(amountMode: 'preset' | 'custom' = 'custom') {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: (url instanceof Request ? url.url : url.toString()).endsWith('capabilities')
          ? { ...stripeCapabilities }
          : previewData(JSON.parse(typeof init?.body === 'string' ? init.body : '')),
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function wrapper({ children }: { children: ReactNode }) {
    return <AccountQueryProvider source={source}>{children}</AccountQueryProvider>;
  }
  const view = renderHook(
    ({ paused }) => {
      const capabilities = useStripeCapabilities(initial);
      const capabilitySource = useMemo(
        () => ({
          data: capabilities.data,
          revision: capabilities.revision,
          fetching: capabilities.isFetching,
        }),
        [capabilities.data, capabilities.revision, capabilities.isFetching],
      );
      return {
        capabilities,
        scope: useAccountQueryScope(),
        preview: useTopupPreview({
          amountUsdCents: '2000',
          rawAmount: '20',
          amountMode,
          payCurrency: 'usdttrc20',
          stripeEnabled: !capabilities.isFetching,
          nowEnabled: false,
          source: { stripe: capabilitySource, nowpayments: capabilitySource },
          paused,
        }),
      };
    },
    { initialProps: { paused: false }, wrapper },
  );
  return { ...view, fetcher };
}

test('preset quote refreshes immediately after a capability source change', async () => {
  const f = display('preset');
  await advance(1);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
  const pending = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValueOnce(pending.promise);
  act(() => void f.result.current.capabilities.refresh());
  await advance(1);
  expect(f.result.current.preview.stripe).toBeNull();
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: stripeCapabilities }));
    await pending.promise;
  });
  await advance(1);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
  expect(f.fetcher).toHaveBeenCalledTimes(3);
});
async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

test('same-content capability refresh at the same timestamp invalidates the existing quote and fetches a replacement', async () => {
  const f = display();
  expect(f.fetcher).not.toHaveBeenCalled();
  await advance(300);
  await advance(1);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
  const timestamp = f.result.current.capabilities.dataUpdatedAt;
  vi.setSystemTime(timestamp);
  const pending = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValueOnce(pending.promise);
  act(() => void f.result.current.capabilities.refresh());
  await advance(1);
  expect(f.result.current.capabilities.dataUpdatedAt).toBe(timestamp);
  expect(f.result.current.preview.stripe).toBeNull();
  expect(
    f.fetcher.mock.calls.map(([url]) => (url instanceof Request ? url.url : url.toString())),
  ).toEqual(['/api/console/billing/preview', '/api/console/billing/stripe/capabilities']);
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: stripeCapabilities }));
    await pending.promise;
  });
  await advance(1);
  expect(f.fetcher).toHaveBeenCalledTimes(3);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
});

test('reusing the first SSR capability snapshot never cancels payment preparation or causes an automatic duplicate', async () => {
  const f = display();
  const pending = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValue(pending.promise);
  let prepared = Promise.resolve({
    ok: false as const,
    error: { kind: 'aborted' as const },
  }) as ReturnType<typeof f.result.current.preview.prepare>;
  act(() => {
    prepared = f.result.current.preview.prepare({
      amountUsdCents: '2000',
      payCurrency: 'usdttrc20',
      providers: ['stripe'],
    });
  });
  f.rerender({ paused: true });
  await advance(0);
  expect(f.fetcher).toHaveBeenCalledOnce();
  expect(f.fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await act(async () => {
    pending.resolve(
      Response.json({
        ok: true,
        data: previewData({ amountUsdCents: '2000', payCurrency: 'usdttrc20' }),
      }),
    );
    await prepared;
  });
  expect(await prepared).toMatchObject({ ok: true });
  expect(f.fetcher).toHaveBeenCalledOnce();
  f.rerender({ paused: false });
  expect(f.result.current.preview.stripe).toBeNull();
  await advance(300);
  await advance(1);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
});

test('starting a deferred capability refresh hides the old quote before completion and cancels old preview reads', async () => {
  const f = display();
  const slowQuote = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValueOnce(slowQuote.promise);
  await advance(300);
  const quoteSignal = f.fetcher.mock.calls[0][1]?.signal;
  const slowCapabilities = Promise.withResolvers<Response>();
  f.fetcher.mockReturnValueOnce(slowCapabilities.promise);
  act(() => void f.result.current.capabilities.refresh());
  await advance(1);
  expect(f.result.current.capabilities.isFetching).toBe(true);
  expect(f.result.current.preview.stripe).toBeNull();
  expect(quoteSignal?.aborted).toBe(true);
  expect(f.result.current.preview.stripeFetching).toBe(false);
  expect(f.fetcher).toHaveBeenCalledTimes(2);
  await act(async () => {
    slowCapabilities.resolve(Response.json({ ok: true, data: { ...stripeCapabilities } }));
    await slowCapabilities.promise;
  });
  await advance(1);
  await advance(300);
  await advance(1);
  expect(f.fetcher).toHaveBeenCalledTimes(3);
  expect(f.result.current.preview.stripe).toMatchObject({ ok: true });
});

test('an offline-paused capability query ends aria busy even when SSR seeding is unavailable', () => {
  onlineManager.setOnline(false);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0, bootstrap: false }),
    subscribe: () => () => {},
  };
  function wrapper({ children }: { children: ReactNode }) {
    return <AccountQueryProvider source={source}>{children}</AccountQueryProvider>;
  }
  const view = renderHook(
    () =>
      useTopupCapabilities({
        capabilities: {
          owner,
          result: { ok: true, data: nowCapabilities },
          dataUpdatedAt: Date.now(),
        },
        stripeCapabilities: initial,
      }),
    { wrapper },
  );
  expect(view.result.current.stripeQuery.fetchStatus).toBe('paused');
  expect(view.result.current.nowQuery.fetchStatus).toBe('paused');
  expect(view.result.current.pending).toBe(false);
  view.unmount();
});

function trigger(event: 'focus' | 'reconnect') {
  act(() => {
    if (event === 'focus') focusManager.setFocused(false);
    else onlineManager.setOnline(false);
  });
  act(() => {
    if (event === 'focus') focusManager.setFocused(true);
    else onlineManager.setOnline(true);
  });
}

test.each(['focus', 'reconnect'] as const)(
  'capabilities skip fresh %s events and revalidate after their five minute freshness expires',
  async (event) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: true, data: stripeCapabilities })),
      );
    vi.stubGlobal('fetch', fetcher);
    const source = {
      getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
      subscribe: () => () => {},
    };
    function wrapper({ children }: { children: ReactNode }) {
      return (
        <AccountQueryProvider source={source}>
          <QueryFocusBridge />
          {children}
        </AccountQueryProvider>
      );
    }
    const snapshot = { ...initial, dataUpdatedAt: Date.now() };
    const view = renderHook(() => useStripeCapabilities(snapshot), { wrapper });
    trigger(event);
    await advance(1);
    expect(fetcher).not.toHaveBeenCalled();
    await advance(300001);
    expect(view.result.current.isStale).toBe(true);
    trigger(event);
    await advance(1);
    expect(fetcher).toHaveBeenCalledExactlyOnceWith(
      '/api/console/billing/stripe/capabilities',
      expect.any(Object),
    );
  },
);

test('an expired NOW focus refresh cancels its old quote and replaces it without refetching fresh Stripe capabilities or quotes', async () => {
  const slowQuote = Promise.withResolvers<Response>();
  const slowCapabilities = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    if (url === '/api/console/billing/nowpayments/capabilities') return slowCapabilities.promise;
    const input = JSON.parse(typeof init?.body === 'string' ? init.body : '');
    if (input.providers[0] === 'nowpayments') return slowQuote.promise;
    return Promise.resolve(Response.json({ ok: true, data: previewData(input) }));
  });
  vi.stubGlobal('fetch', fetcher);
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  function wrapper({ children }: { children: ReactNode }) {
    return <AccountQueryProvider source={source}>{children}</AccountQueryProvider>;
  }
  const snapshots = {
    capabilities: {
      owner,
      result: { ok: true as const, data: nowCapabilities },
      dataUpdatedAt: Date.now() - 299000,
    },
    stripeCapabilities: { ...initial, dataUpdatedAt: Date.now() },
  };
  const view = renderHook(
    () => {
      const caps = useTopupCapabilities(snapshots);
      return {
        caps,
        preview: useTopupQuote(
          { cents: '2500', currency: 'usdttrc20', raw: '25', mode: 'custom' },
          {
            ...caps,
            creating: false,
          },
        ),
      };
    },
    { wrapper },
  );
  await advance(300);
  await advance(1);
  expect(view.result.current.preview.stripe).toMatchObject({ ok: true });
  const oldNowSignal = fetcher.mock.calls[1][1]?.signal;
  await advance(800);
  trigger('focus');
  await advance(1);
  expect(view.result.current.caps.nowQuery.isFetching).toBe(true);
  expect(view.result.current.preview.nowpayments).toBeNull();
  expect(oldNowSignal?.aborted).toBe(true);
  expect(view.result.current.preview.stripe).toMatchObject({ ok: true });
  expect(fetcher).toHaveBeenCalledTimes(4);
  fetcher.mockImplementation((_url, init) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: previewData(JSON.parse(typeof init?.body === 'string' ? init.body : '')),
      }),
    ),
  );
  await act(async () => {
    slowCapabilities.resolve(Response.json({ ok: true, data: { ...nowCapabilities } }));
    await slowCapabilities.promise;
  });
  await advance(1);
  await advance(300);
  await advance(1);
  expect(fetcher).toHaveBeenCalledTimes(5);
  const body = fetcher.mock.calls[4][1]?.body;
  expect(JSON.parse(typeof body === 'string' ? body : '')).toMatchObject({
    providers: ['nowpayments'],
  });
  expect(view.result.current.preview.nowpayments).toMatchObject({ ok: true });
  expect(view.result.current.preview.stripe).toMatchObject({ ok: true });
});
