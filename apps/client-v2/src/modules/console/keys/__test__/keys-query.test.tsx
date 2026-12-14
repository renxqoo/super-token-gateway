import {
  act,
  fireEvent,
  render,
  renderHook,
  screen,
  waitFor,
  within,
} from '@testing-library/react';
import { dehydrate } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { useLayoutEffect, type ReactNode } from 'react';
import {
  AccountQueryProvider,
  QueryFocusBridge,
  accountQueryKey,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreRevokeKeyDialog } from '../core-revoke-key-dialog';
import { CoreCreateKeyDialog } from '../core-create-key-dialog';
import { CoreKeysPage } from '../core-keys-page';
import { useKeysQuery, useKeyModelsQuery, keysQueryKey } from '../query';
import {
  actions,
  created,
  initial,
  key,
  keysSnapshot,
  keysTestOwner,
} from '../testing/core-keys-fixture';
import type { AuthResult } from '../../../auth';
import type { CreatedCoreKey } from '../core-keys-contract';

function identitySource() {
  let identity: AccountQueryIdentity = {
    status: 'authenticated',
    owner: keysTestOwner,
    revision: 0,
  };
  const listeners = new Set<() => void>();
  return {
    getIdentity: () => identity,
    subscribe: (notify: () => void) => {
      listeners.add(notify);
      return () => listeners.delete(notify);
    },
    change(next: AccountQueryIdentity) {
      identity = next;
      listeners.forEach((notify) => notify());
    },
  };
}

function harness(source = identitySource()) {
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
      <ConsoleTestProvider>
        <AccountQueryProvider source={source}>
          <QueryFocusBridge />
          <Capture />
          {children}
        </AccountQueryProvider>
      </ConsoleTestProvider>
    );
  }
  return {
    source,
    Provider,
    scope: () => {
      if (!current) throw new Error('No query scope');
      return current;
    },
  };
}

afterEach(() => vi.unstubAllGlobals());

test('fresh SSR keys hydrate with zero HTTP reads while matching consumers share one refresh', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(initial));
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = keysSnapshot(initial);
  const view = renderHook(
    () => ({ first: useKeysQuery({}, seed), second: useKeysQuery({}, seed) }),
    { wrapper: Provider },
  );
  expect(view.result.current.first.data?.items[0].name).toBe('Production');
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    void view.result.current.first.refresh();
    void view.result.current.second.refresh();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.result.current.first.isFetching).toBe(false));
  expect(view.result.current.second.data).toEqual(initial.data);
  const [call] = fetcher.mock.calls;
  const [, init] = call;
  expect(init).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
  expect(new Headers(init?.headers).get('X-OneAster-Owner')).toBe('42');
});

test('a new page or filter never receives the default SSR page and cancellation ignores late old data', async () => {
  const old = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { ...initial.data, page: 2, items: [{ ...key, name: 'Page two' }] },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = keysSnapshot(initial);
  const view = renderHook(({ page }) => useKeysQuery({ page, search: 'filtered' }, seed), {
    initialProps: { page: 1 },
    wrapper: Provider,
  });
  expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  view.rerender({ page: 2 });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(view.result.current.data?.page).toBe(2));
  await act(async () => {
    old.resolve(Response.json(initial));
    await old.promise;
  });
  expect(view.result.current.data?.items[0].name).toBe('Page two');
});

test('key forbidden hides cached rows, stops automatic reads and only manual success restores them', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }),
    )
    .mockResolvedValueOnce(Response.json(initial));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  const seed = keysSnapshot(initial);
  const view = renderHook(() => useKeysQuery({}, seed), { wrapper: Provider });
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.error?.kind).toBe('forbidden'));
  expect(view.result.current.data).toBeUndefined();
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('Production');
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  expect(fetcher).toHaveBeenCalledOnce();
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.data?.items[0].name).toBe('Production'));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('temporary key read errors retain authorized data and reject malformed pages without caching secrets', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, data: { ...initial.data, page: 2 } }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const seed = keysSnapshot(initial);
  const view = renderHook(() => useKeysQuery({}, seed), { wrapper: Provider });
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.error?.kind).toBe('network'));
  expect(view.result.current.data?.items[0].name).toBe('Production');
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.error?.kind).toBe('invalid-response'));
  expect(view.result.current.data?.page).toBe(1);
});

test('a switched account cancels key models and cannot receive the old catalog', async () => {
  const old = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(
      Response.json({ ok: true, data: [{ id: 'new/model', available: true }] }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, source, scope } = harness();
  const view = renderHook(() => useKeyModelsQuery(), { wrapper: Provider });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  act(() =>
    source.change({
      status: 'authenticated',
      owner: { id: '99', issuer: keysTestOwner.issuer },
      revision: 1,
    }),
  );
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(view.result.current.data?.[0].id).toBe('new/model'));
  await act(async () => {
    old.resolve(Response.json({ ok: true, data: [{ id: 'old/model', available: true }] }));
    await old.promise;
  });
  expect(view.result.current.data?.[0].id).toBe('new/model');
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain('old/model');
});

test('successful creation keeps the one-time secret out of both real caches and invalidates only this account keys', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json(initial));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  const port = actions();
  render(
    <Provider>
      <CoreKeysPage initial={keysSnapshot(initial)} actions={port} apiOrigin={null} />
    </Provider>,
  );
  const wallet = accountQueryKey(0, ['account', keysTestOwner.issuer, '42', 'billing', 'wallet']);
  const usage = accountQueryKey(0, ['account', keysTestOwner.issuer, '42', 'analytics']);
  const otherKeys = accountQueryKey(0, keysQueryKey({ ...keysTestOwner, id: '99' }));
  for (const queryKey of [wallet, usage, otherKeys])
    scope().client.setQueryData(queryKey, { marker: 'unchanged' });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Key name'), { target: { value: 'Project' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(await screen.findByText(created.data.secret)).toBeVisible();
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(port.create).toHaveBeenCalledOnce();
  for (const queryKey of [wallet, usage, otherKeys])
    expect(scope().client.getQueryState(queryKey)?.isInvalidated).toBe(false);
  const cached = JSON.stringify({
    query: scope()
      .client.getQueryCache()
      .getAll()
      .map((query) => query.state),
    mutation: scope().client.getMutationCache().getAll(),
    dehydrated: dehydrate(scope().client),
  });
  expect(cached).not.toContain(created.data.secret);
  expect(scope().client.getMutationCache().getAll()).toHaveLength(0);
  act(() => {
    scope().rejectIdentity();
  });
  expect(screen.queryByText(created.data.secret)).not.toBeInTheDocument();
});

test('an identity rejection during an in-flight creation blocks its callback even before auth revision changes', async () => {
  const operation = Promise.withResolvers<AuthResult<CreatedCoreKey>>();
  const port = actions();
  vi.mocked(port.create).mockReturnValue(operation.promise);
  const completed = vi.fn();
  const { Provider, scope } = harness();
  render(
    <Provider>
      <CoreCreateKeyDialog actions={port} onClose={vi.fn()} onCreated={completed} />
    </Provider>,
  );
  fireEvent.change(screen.getByLabelText('Key name'), { target: { value: 'Project' } });
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  act(() => {
    scope().rejectIdentity();
  });
  await act(async () => {
    operation.resolve(created);
    await operation.promise;
  });
  expect(completed).not.toHaveBeenCalled();
  expect(scope().client.getQueryCache().getAll()).toHaveLength(0);
  expect(scope().client.getMutationCache().getAll()).toHaveLength(0);
});

test('a successful key command is not resubmitted when its list refresh fails', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 })),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = harness();
  const port = actions();
  render(
    <Provider>
      <CoreKeysPage initial={keysSnapshot(initial)} actions={port} apiOrigin={null} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByLabelText('Key name'), { target: { value: 'Project' } });
  fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
  expect(await screen.findByText(created.data.secret)).toBeVisible();
  await screen.findByRole('alert', { name: /Unable to connect/ });
  expect(port.create).toHaveBeenCalledOnce();
  fetcher.mockResolvedValue(Response.json(initial));
  fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
  expect(port.create).toHaveBeenCalledOnce();
  expect(screen.getByText(created.data.secret)).toBeVisible();
});

test('unrecognized secret fields from a list response are discarded before entering Query cache', async () => {
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(
    Response.json({
      ok: true,
      data: { ...initial.data, items: [{ ...key, secret: 'sk-should-never-be-cached' }] },
    }),
  );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  const view = renderHook(() => useKeysQuery({}), { wrapper: Provider });
  await waitFor(() => expect(view.result.current.data?.items[0].name).toBe('Production'));
  expect(JSON.stringify(dehydrate(scope().client))).not.toContain('sk-should-never-be-cached');
  expect(JSON.stringify(view.result.current.data)).not.toContain('secret');
});

test('an identity rejection during an in-flight revocation blocks success and refresh callbacks', async () => {
  const operation = Promise.withResolvers<AuthResult<null>>();
  const port = actions();
  vi.mocked(port.revoke).mockReturnValue(operation.promise);
  const completed = vi.fn();
  const { Provider, scope } = harness();
  render(
    <Provider>
      <CoreRevokeKeyDialog apiKey={key} actions={port} onClose={vi.fn()} onRevoked={completed} />
    </Provider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Revoke key' }));
  act(() => {
    scope().rejectIdentity();
  });
  await act(async () => {
    operation.resolve({ ok: true, data: null });
    await operation.promise;
  });
  expect(completed).not.toHaveBeenCalled();
  expect(scope().client.getMutationCache().getAll()).toHaveLength(0);
});
