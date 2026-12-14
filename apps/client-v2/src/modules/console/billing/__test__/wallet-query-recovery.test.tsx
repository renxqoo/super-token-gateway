import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useLayoutEffect, type ReactNode } from 'react';
import { onlineManager } from '@tanstack/react-query';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '../../../../lib/query';
import { ConsoleRecoveryProvider } from '../../account';
import { useWalletQuery, type WalletInitial } from '../query';

const owner = { id: '42', issuer: 'https://core.example' };
const wallet = { userId: owner.id, balanceMicro: '50000' };

afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

function fixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  const recover = vi.fn(() => Promise.resolve());
  function Inspect() {
    const current = useAccountQueryScope();
    useLayoutEffect(() => {
      scope = current;
    }, [current]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        <Inspect />
        <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>
      </AccountQueryProvider>
    );
  }
  return {
    Provider,
    recover,
    change(next: AccountQueryIdentity) {
      identity = next;
      for (const notify of listeners) notify();
    },
    scope() {
      if (!scope) throw new Error('Missing scope');
      return scope;
    },
  };
}

function Balance({ initial }: { initial: WalletInitial }) {
  const result = useWalletQuery(initial);
  return <p>{result.data?.balanceMicro ?? result.error?.kind ?? 'pending'}</p>;
}

test.each<WalletInitial['result']>([
  { ok: true, data: { userId: owner.id, balanceMicro: '10000' } },
  { ok: false, error: { kind: 'forbidden' } },
  { ok: false, error: { kind: 'unauthenticated' } },
  { ok: false, error: { kind: 'session-changed' } },
  { ok: false, error: { kind: 'network' } },
  { ok: false, error: { kind: 'timeout' } },
])(
  'a new consumer ignores an old same-owner SSR result after logout and login: %j',
  async (result) => {
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: wallet }));
    vi.stubGlobal('fetch', fetcher);
    const initial = { owner, result, dataUpdatedAt: Date.now() };
    const view = render(<f.Provider>{null}</f.Provider>);
    act(() => f.change({ status: 'anonymous', revision: 1 }));
    act(() => f.change({ status: 'authenticated', owner, revision: 2 }));
    expect(
      f.scope().initialData({ owner, data: result, dataUpdatedAt: initial.dataUpdatedAt }),
    ).toBeNull();
    view.rerender(
      <f.Provider>
        <Balance initial={initial} />
      </f.Provider>,
    );
    await screen.findByText(wallet.balanceMicro);
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.recover).not.toHaveBeenCalled();
    expect(f.scope().enabled).toBe(true);
  },
);

test.each([
  { kind: 'network', event: 'focus' },
  { kind: 'timeout', event: 'focus' },
  { kind: 'network', event: 'reconnect' },
  { kind: 'timeout', event: 'reconnect' },
] as const)(
  'initial $kind does not repeat on mount but recovers on $event',
  async ({ kind, event }) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: wallet }));
    vi.stubGlobal('fetch', fetcher);
    const initial: WalletInitial = {
      owner,
      result: { ok: false, error: { kind } },
      dataUpdatedAt: Date.now(),
    };
    const view = renderHook(() => useWalletQuery(initial, true), { wrapper: f.Provider });
    await act(async () => {
      await Promise.resolve();
    });
    expect(view.result.current.error?.kind).toBe(kind);
    expect(view.result.current.isFetching).toBe(false);
    expect(fetcher).not.toHaveBeenCalled();
    act(() => {
      if (event === 'focus') fireEvent(window, new Event('focus'));
      else {
        onlineManager.setOnline(false);
        onlineManager.setOnline(true);
      }
    });
    await waitFor(() => expect(view.result.current.data).toEqual(wallet));
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

function RefreshableBalance({ initial, id }: { initial: WalletInitial; id: string }) {
  const result = useWalletQuery(initial, true);
  return (
    <div>
      <p data-testid={id}>{result.data?.balanceMicro ?? result.error?.kind ?? 'pending'}</p>
      <button onClick={() => void result.refresh()}>Refresh {id}</button>
    </div>
  );
}

test.each([
  { consumer: 'new', outerClone: false },
  { consumer: 'new', outerClone: true },
  { consumer: 'remounted', outerClone: false },
  { consumer: 'remounted', outerClone: true },
] as const)(
  '$consumer consumer cannot replay a consumed SSR denial after manual recovery, outer clone: $outerClone',
  async ({ consumer, outerClone }) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: wallet })));
    vi.stubGlobal('fetch', fetcher);
    const initial: WalletInitial = {
      owner,
      result: { ok: false, error: { kind: 'forbidden' } },
      dataUpdatedAt: Date.now() - 60000,
    };
    const view = render(
      <f.Provider>
        <RefreshableBalance key="original" id="original" initial={initial} />
      </f.Provider>,
    );
    expect(screen.getByTestId('original')).toHaveTextContent('forbidden');
    expect(fetcher).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Refresh original' }));
    await waitFor(() => expect(screen.getByTestId('original')).toHaveTextContent('50000'));
    expect(fetcher).toHaveBeenCalledOnce();
    const replay = outerClone ? { ...initial } : initial;
    view.rerender(
      <f.Provider>
        {consumer === 'new' && (
          <RefreshableBalance key="original" id="original" initial={initial} />
        )}
        <RefreshableBalance key="replacement" id="replacement" initial={replay} />
      </f.Provider>,
    );
    await act(async () => {
      await Promise.resolve();
    });
    expect(screen.getByTestId('replacement')).toHaveTextContent('50000');
    if (consumer === 'new') expect(screen.getByTestId('original')).toHaveTextContent('50000');
    fireEvent(window, new Event('focus'));
    await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
    expect(screen.getByTestId('replacement')).toHaveTextContent('50000');
    expect(f.recover).not.toHaveBeenCalled();
  },
);

test.each(['same', 'older'] as const)(
  'a new SSR result with %s server timestamp still revokes a manually recovered wallet',
  async (timestamp) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: wallet })));
    vi.stubGlobal('fetch', fetcher);
    const initial: WalletInitial = {
      owner,
      result: { ok: false, error: { kind: 'forbidden' } },
      dataUpdatedAt: Date.now() - 60000,
    };
    const view = render(
      <f.Provider>
        <RefreshableBalance id="original" initial={initial} />
      </f.Provider>,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Refresh original' }));
    await waitFor(() => expect(screen.getByTestId('original')).toHaveTextContent('50000'));
    const next: WalletInitial = {
      ...initial,
      result: structuredClone(initial.result),
      dataUpdatedAt: timestamp === 'same' ? initial.dataUpdatedAt : 1,
    };
    view.rerender(
      <f.Provider>
        <RefreshableBalance id="original" initial={initial} />
        <RefreshableBalance id="next" initial={next} />
      </f.Provider>,
    );
    expect(screen.getByTestId('next')).toHaveTextContent('forbidden');
    await waitFor(() => expect(screen.getByTestId('original')).toHaveTextContent('forbidden'));
    fireEvent(window, new Event('focus'));
    act(() => {
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(f.recover).not.toHaveBeenCalled();
  },
);

test('mounting another denied consumer does not cancel manual recovery or enable automatic reads', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const f = fixture();
  const response = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(response.promise)
    .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: wallet })));
  vi.stubGlobal('fetch', fetcher);
  const initial: WalletInitial = {
    owner,
    result: { ok: false, error: { kind: 'forbidden' } },
    dataUpdatedAt: Date.now(),
  };
  const view = render(
    <f.Provider>
      <RefreshableBalance id="original" initial={initial} />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh original' }));
  const signal = fetcher.mock.calls[0]?.[1]?.signal;
  expect(signal).toBeInstanceOf(AbortSignal);
  view.rerender(
    <f.Provider>
      <RefreshableBalance id="original" initial={initial} />
      <RefreshableBalance id="next" initial={{ ...initial }} />
    </f.Provider>,
  );
  fireEvent(window, new Event('focus'));
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(signal?.aborted).toBe(false);
  expect(screen.getByTestId('original')).toHaveTextContent('forbidden');
  expect(screen.getByTestId('next')).toHaveTextContent('forbidden');
  await act(async () => {
    response.resolve(Response.json({ ok: false, error: { kind: 'invalid-response' } }));
    await response.promise;
  });
  await waitFor(() => expect(screen.getByTestId('original')).toHaveTextContent('invalid-response'));
  fireEvent(window, new Event('focus'));
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await act(async () => {
    await Promise.resolve();
  });
  expect(fetcher).toHaveBeenCalledOnce();
  fireEvent.click(screen.getByRole('button', { name: 'Refresh next' }));
  await waitFor(() => expect(screen.getByTestId('original')).toHaveTextContent('50000'));
  expect(screen.getByTestId('next')).toHaveTextContent('50000');
  expect(fetcher).toHaveBeenCalledTimes(2);
});
