import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useEffect, useState, type ReactNode } from 'react';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  accountQueryKey,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { ConsoleRecoveryProvider } from '../../account';
import { WalletPage } from '../wallet-page';
import { WalletOverview } from '../wallet-overview';
import type { WalletInitial } from '../query';
import { walletQueryKey } from '../cache';

const owner = { id: '42', issuer: 'https://core.example' };
const initial: WalletInitial = {
  owner,
  result: { ok: true, data: { userId: '42', balanceMicro: '10000' } },
  dataUpdatedAt: Date.now(),
};
afterEach(() => vi.unstubAllGlobals());

function sourceFixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
  const listeners = new Set<() => void>();
  return {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
    change: (next: AccountQueryIdentity) => {
      identity = next;
      for (const notify of listeners) notify();
    },
  };
}

function fixture() {
  const source = sourceFixture();
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  function Inspect() {
    const value = useAccountQueryScope();
    useEffect(() => {
      scope = value;
    }, [value]);
    return null;
  }
  function Provider({ children }: { children: ReactNode }) {
    return (
      <AccountQueryProvider source={source}>
        <QueryFocusBridge />
        <Inspect />
        <ConsoleTestProvider>{children}</ConsoleTestProvider>
      </AccountQueryProvider>
    );
  }
  return {
    source,
    Provider,
    scope: () => {
      if (!scope) throw new Error('Missing scope');
      return scope;
    },
  };
}

test('wallet page and overview share authoritative SSR data and one HTTP refresh', async () => {
  const f = fixture();
  const next = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(next.promise);
  vi.stubGlobal('fetch', fetcher);
  render(
    <f.Provider>
      <WalletPage initial={initial} />
      <WalletOverview initial={initial} />
    </f.Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  expect(screen.getAllByText('1.0000')).toHaveLength(2);
  fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
  fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[1]);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]).toMatchObject([
    '/api/console/billing/wallet',
    {
      credentials: 'same-origin',
      cache: 'no-store',
    },
  ]);
  const headers = new Headers(fetcher.mock.calls[0][1]?.headers);
  expect(headers.get('X-OneAster-Owner')).toBe('42');
  expect(headers.get('X-OneAster-Issuer')).toBe(owner.issuer);
  expect(headers.get('Accept-Language')).toBe('en');
  next.resolve(Response.json({ ok: true, data: { userId: '42', balanceMicro: '-12345' } }));
  await waitFor(() => expect(screen.getAllByText('-1.2345')).toHaveLength(2));
});

test.each([{ kind: 'forbidden' as const }, { kind: 'business' as const, httpStatus: 404 }])(
  'wallet $kind revocation clears shared cached data and only explicit authorized recovery resumes reads',
  async (error) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementationOnce(() => jsonResponse({ ok: false, error }))
      .mockImplementationOnce(() =>
        jsonResponse({ ok: false, error: { kind: 'invalid-response' } }),
      )
      .mockImplementation(() =>
        jsonResponse({ ok: true, data: { userId: '42', balanceMicro: '25000' } }),
      );
    vi.stubGlobal('fetch', fetcher);
    render(
      <f.Provider>
        <WalletPage initial={initial} refreshOnFocus />
        <WalletOverview initial={initial} />
      </f.Provider>,
    );
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await waitFor(() => expect(screen.queryByText('1.0000')).not.toBeInTheDocument());
    expect(
      f.scope().client.getQueryData(accountQueryKey(f.scope().epoch, walletQueryKey(owner))),
    ).toEqual({ denied: true });
    fireEvent(window, new Event('focus'));
    fireEvent(document, new Event('visibilitychange'));
    await act(flush);
    expect(fetcher).toHaveBeenCalledOnce();
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await screen.findAllByRole('alert');
    await waitFor(() =>
      expect(screen.getAllByRole('button', { name: 'Refresh' })[0]).toBeEnabled(),
    );
    fireEvent(window, new Event('focus'));
    await act(flush);
    expect(fetcher).toHaveBeenCalledTimes(2);
    fireEvent.click(screen.getAllByRole('button', { name: 'Refresh' })[0]);
    await waitFor(() => expect(screen.getAllByText('2.5000')).toHaveLength(2));
  },
);

test('same-owner authentication recovery cannot revive an old wallet SSR snapshot before confirmation', async () => {
  const f = fixture();
  const recovered = Promise.withResolvers<void>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementationOnce(() => jsonResponse({ ok: false, error: { kind: 'unauthenticated' } }))
    .mockImplementation(() =>
      jsonResponse({ ok: true, data: { userId: '42', balanceMicro: '50000' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const recover = vi.fn(() => recovered.promise);
  function View() {
    const [extra, show] = useState(false);
    return (
      <ConsoleRecoveryProvider recover={recover}>
        <button onClick={() => show(true)}>Mount overview</button>
        <WalletPage initial={initial} />
        {extra && <WalletOverview initial={initial} />}
      </ConsoleRecoveryProvider>
    );
  }
  render(
    <f.Provider>
      <View />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(recover).toHaveBeenCalledOnce());
  expect(f.scope().enabled).toBe(false);
  expect(
    f
      .scope()
      .client.getQueryCache()
      .getAll()
      .every((query) => query.state.data === undefined),
  ).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: 'Mount overview' }));
  expect(screen.queryByText('1.0000')).not.toBeInTheDocument();
  act(() => {
    f.source.change({ status: 'restoring', revision: 0 });
    f.source.change({ status: 'authenticated', owner, revision: 0 });
  });
  expect(f.scope().enabled).toBe(false);
  expect(fetcher).toHaveBeenCalledOnce();
  await act(async () => {
    recovered.resolve();
    await recovered.promise;
  });
  await waitFor(() => expect(screen.getAllByText('5.0000')).toHaveLength(2));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('ordinary wallet focus uses freshness while payment return focus forces a shared read', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      jsonResponse({ ok: true, data: { userId: '42', balanceMicro: '70000' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  const view = render(
    <f.Provider>
      <WalletPage initial={{ ...initial, dataUpdatedAt: Date.now() }} />
    </f.Provider>,
  );
  fireEvent(window, new Event('focus'));
  await act(flush);
  expect(fetcher).not.toHaveBeenCalled();
  view.rerender(
    <f.Provider>
      <WalletPage initial={{ ...initial, dataUpdatedAt: Date.now() }} refreshOnFocus />
    </f.Provider>,
  );
  fireEvent(window, new Event('focus'));
  await screen.findByText('7.0000');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('ordinary wallet focus rereads only after its 15 second freshness window', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const now = Date.now();
  const time = vi.spyOn(Date, 'now').mockReturnValue(now);
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      jsonResponse({ ok: true, data: { userId: '42', balanceMicro: '70000' } }),
    );
  vi.stubGlobal('fetch', fetcher);
  render(
    <f.Provider>
      <WalletPage initial={{ ...initial, dataUpdatedAt: now }} />
    </f.Provider>,
  );
  fireEvent(window, new Event('focus'));
  await act(flush);
  expect(fetcher).not.toHaveBeenCalled();
  time.mockReturnValue(now + 15001);
  fireEvent(window, new Event('focus'));
  await screen.findByText('7.0000');
  expect(fetcher).toHaveBeenCalledOnce();
});

test('origin denial retains an authorized wallet and never suspends the account scope', async () => {
  const f = fixture();
  vi.stubGlobal(
    'fetch',
    vi
      .fn<typeof fetch>()
      .mockImplementation(() =>
        jsonResponse({ ok: false, error: { kind: 'forbidden', upstreamCode: 'origin_denied' } }),
      ),
  );
  render(
    <f.Provider>
      <WalletPage initial={initial} />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await screen.findByRole('alert');
  expect(screen.getByText('1.0000')).toBeVisible();
  expect(f.scope().enabled).toBe(true);
  expect(f.scope().epoch).toBe(0);
});

test.each([
  { userId: '43', balanceMicro: '90000' },
  { userId: '42', balanceMicro: 90000 },
  { userId: '42', balanceMicro: '9.0000' },
  { userId: '42', balanceMicro: 'NaN' },
])('malformed wallet DTO cannot replace the last authorized balance: %j', async (data) => {
  const f = fixture();
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockImplementation(() => jsonResponse({ ok: true, data })),
  );
  render(
    <f.Provider>
      <WalletPage initial={initial} />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  expect(await screen.findByRole('alert')).toHaveTextContent('unexpected response');
  expect(screen.getByText('1.0000')).toBeVisible();
});

function jsonResponse(data: unknown) {
  return Promise.resolve(Response.json(data));
}
async function flush() {
  await Promise.resolve();
}

test('server permission denial hides a wallet even when the server clock is behind the browser', () => {
  const f = fixture();
  const view = render(
    <f.Provider>
      <WalletPage initial={initial} />
    </f.Provider>,
  );
  expect(screen.getByText('1.0000')).toBeVisible();
  view.rerender(
    <f.Provider>
      <WalletPage
        initial={{ owner, result: { ok: false, error: { kind: 'forbidden' } }, dataUpdatedAt: 1 }}
      />
    </f.Provider>,
  );
  expect(screen.queryByText('1.0000')).not.toBeInTheDocument();
});

test('a newly mounted consumer cannot seed an old successful wallet after shared revocation', async () => {
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => jsonResponse({ ok: false, error: { kind: 'forbidden' } }));
  vi.stubGlobal('fetch', fetcher);
  const oldServerData = { ...initial, dataUpdatedAt: Date.now() + 60000 };
  const view = render(
    <f.Provider>
      <WalletPage initial={oldServerData} />
    </f.Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
  await waitFor(() => expect(screen.queryByText('1.0000')).not.toBeInTheDocument());
  view.rerender(
    <f.Provider>
      <WalletPage initial={oldServerData} />
      <WalletOverview initial={oldServerData} />
    </f.Provider>,
  );
  expect(screen.queryByText('1.0000')).not.toBeInTheDocument();
  expect(fetcher).toHaveBeenCalledOnce();
});
