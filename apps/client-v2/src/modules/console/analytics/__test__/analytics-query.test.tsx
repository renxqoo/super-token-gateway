import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useLayoutEffect, type ReactNode } from 'react';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  accountQueryKey,
  useAccountQueryScope,
} from '../../../../lib/query';
import { ConsoleRecoveryProvider } from '../../account';
import { useAnalyticsQuery } from '../query';
import { analyticsQueryKey, invalidateAnalytics } from '../cache';
import type { CoreAnalyticsData } from '../core-analytics-contract';

const owner = { id: '42', issuer: 'https://core.example' };
const query = { from: '2026-11-01T00:00:00Z', to: '2026-11-02T00:00:00Z', page: 1, size: 20 };
const data: CoreAnalyticsData = {
  query,
  total: '1',
  totals: { requests: '1', chargeMicro: '7' },
  trend: { ok: false, error: { kind: 'timeout' } },
  items: [
    {
      id: '1',
      requestId: 'request-1',
      model: 'org/model',
      chargeMicro: '7',
      inputTokens: '2',
      outputTokens: '3',
      durationMs: 120,
      createdAt: '2026-11-01T00:01:00Z',
    },
  ],
};

function harness(recover = vi.fn(() => Promise.resolve())) {
  const source = {
    getIdentity: () => ({ status: 'authenticated' as const, owner, revision: 0 }),
    subscribe: () => () => {},
  };
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    }, [scope]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        <Capture />
        <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
      </AccountQueryProvider>
    );
  }
  return {
    Provider,
    recover,
    scope: () => {
      if (!current) throw new Error('No scope');
      return current;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

test('fresh analytics SSR makes no HTTP request and trend timeouts remain local to successful totals and rows', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, data }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
  const view = renderHook(
    () => ({ first: useAnalyticsQuery(query, seed), second: useAnalyticsQuery(query, seed) }),
    { wrapper: Provider },
  );
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    void view.result.current.first.refresh();
    void view.result.current.second.refresh();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.result.current.first.isFetching).toBe(false));
  expect(view.result.current.first.error).toBeNull();
  expect(view.result.current.first.data).toEqual(data);
  expect(view.result.current.second.data?.trend).toEqual({ ok: false, error: { kind: 'timeout' } });
});

test('analytics date, model and page changes read only their exact key instead of seeding default SSR results', async () => {
  const next = { ...query, from: '2026-10-31T00:00:00Z', page: 2, model: 'org/new model' };
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
  const view = renderHook(() => useAnalyticsQuery(next, seed), { wrapper: Provider });
  expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  const [call] = fetcher.mock.calls;
  const [input] = call;
  const url = new URL(
    input instanceof Request ? input.url : input.toString(),
    'https://oneaster.test',
  );
  expect(Object.fromEntries(url.searchParams)).toEqual({ ...next, page: '2', size: '20' });
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: { ...data, query: next } }));
    await pending.promise;
  });
  await waitFor(() => expect(view.result.current.data?.query).toEqual(next));
});

test('a nested trend forbidden hides the whole analytics result until a manual authorized read', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { ...data, trend: { ok: false, error: { kind: 'forbidden' } } },
      }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, data }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, recover, scope } = harness();
  const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
  const view = renderHook(() => useAnalyticsQuery(query, seed), { wrapper: Provider });
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.error?.kind).toBe('forbidden'));
  expect(view.result.current.data).toBeUndefined();
  expect(recover).not.toHaveBeenCalled();
  await act(() => scope().client.invalidateQueries());
  expect(fetcher).toHaveBeenCalledOnce();
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.data?.totals?.chargeMicro).toBe('7'));
});

test.each(['unauthenticated', 'session-changed'] as const)(
  'nested trend %s reaches shared identity recovery and clears all private DTOs',
  async (kind) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        Response.json({ ok: true, data: { ...data, trend: { ok: false, error: { kind } } } }),
      );
    vi.stubGlobal('fetch', fetcher);
    const recover = vi.fn(() => new Promise<void>(() => {}));
    const { Provider, scope } = harness(recover);
    const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
    const view = renderHook(() => useAnalyticsQuery(query, seed), { wrapper: Provider });
    act(() => void view.result.current.refresh());
    await waitFor(() => expect(recover).toHaveBeenCalledOnce());
    expect(recover).toHaveBeenCalledWith(expect.objectContaining({ kind }));
    expect(scope().enabled).toBe(false);
    expect(view.result.current.data).toBeUndefined();
    expect(
      scope()
        .client.getQueryCache()
        .getAll()
        .every((entry) => entry.state.data === undefined),
    ).toBe(true);
  },
);

test('ordinary analytics network failure preserves successful totals and request rows', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 })),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
  const view = renderHook(() => useAnalyticsQuery(query, seed), { wrapper: Provider });
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.error?.kind).toBe('network'));
  expect(view.result.current.data?.items[0].requestId).toBe('request-1');
  expect(view.result.current.data?.totals?.requests).toBe('1');
  expect(fetcher).toHaveBeenCalledTimes(1);
});

test('a response for another date or malformed request amount never replaces authorized analytics', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: true, data: { ...data, query: { ...query, page: 2 } } }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { ...data, items: [{ ...data.items[0], chargeMicro: 'NaN' }] },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = { owner, query, result: { ok: true as const, data }, dataUpdatedAt: Date.now() };
  const view = renderHook(() => useAnalyticsQuery(query, seed), { wrapper: Provider });
  for (let index = 0; index < 2; index++) {
    act(() => void view.result.current.refresh());
    await waitFor(() => expect(view.result.current.isFetching).toBe(false));
    expect(view.result.current.error?.kind).toBe('invalid-response');
    expect(view.result.current.data).toEqual(data);
  }
});

test('usage invalidation is account scoped and inactive metadata never starts a discard-only HTTP read', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  renderHook(() => useAccountQueryScope(), { wrapper: Provider });
  const previous = scope();
  const usage = accountQueryKey(previous.epoch, [...analyticsQueryKey(owner), query]);
  const wallet = accountQueryKey(previous.epoch, [
    'account',
    owner.issuer,
    owner.id,
    'billing',
    'wallet',
  ]);
  previous.client.setQueryData(usage, { data });
  previous.client.setQueryData(wallet, { marker: 'wallet' });
  await act(() => invalidateAnalytics(previous));
  expect(previous.client.getQueryState(usage)?.isInvalidated).toBe(true);
  expect(previous.client.getQueryState(wallet)?.isInvalidated).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    previous.rejectIdentity();
  });
  const current = accountQueryKey(scope().epoch, [...analyticsQueryKey(owner), query]);
  scope().client.setQueryData(current, { data });
  await act(() => invalidateAnalytics(previous));
  expect(scope().client.getQueryState(current)?.isInvalidated).toBe(false);
  expect(fetcher).not.toHaveBeenCalled();
});

test('confirmed execution cancels an uncached analytics read before refreshing all active parameters', async () => {
  const pending = Promise.withResolvers<Response>();
  let confirmed = false;
  const signals: AbortSignal[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url, init) => {
    if (!confirmed) {
      if (init?.signal) signals.push(init.signal);
      return pending.promise;
    }
    const page = Number(
      new URL(
        url instanceof Request ? url.url : String(url),
        'https://oneaster.example',
      ).searchParams.get('page'),
    );
    return Promise.resolve(
      Response.json({
        ok: true,
        data: { ...data, query: { ...query, page }, totals: { requests: '1', chargeMicro: '9' } },
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  const view = renderHook(
    () => ({ one: useAnalyticsQuery(query), two: useAnalyticsQuery({ ...query, page: 2 }) }),
    { wrapper: Provider },
  );
  expect(fetcher).toHaveBeenCalledTimes(2);
  confirmed = true;
  act(() => void invalidateAnalytics(scope()));
  await waitFor(() => expect(signals.every((signal) => signal.aborted)).toBe(true));
  await waitFor(() => expect(view.result.current.one.data?.totals?.chargeMicro).toBe('9'));
  await waitFor(() => expect(view.result.current.two.data?.totals?.chargeMicro).toBe('9'));
  expect(fetcher).toHaveBeenCalledTimes(4);
  pending.resolve(Response.json({ ok: true, data }));
  await act(async () => {
    await pending.promise;
  });
  expect(view.result.current.one.data?.totals?.chargeMicro).toBe('9');
});
