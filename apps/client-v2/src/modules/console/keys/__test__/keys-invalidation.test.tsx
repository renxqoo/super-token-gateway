import { useLayoutEffect, type ReactNode } from 'react';
import { QueryObserver } from '@tanstack/react-query';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { AccountQueryProvider, accountQueryKey, useAccountQueryScope } from '../../../../lib/query';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { CoreKeysPage } from '../core-keys-page';
import { invalidateKeys, keysQueryKey, useKeysQuery, type KeysInitial } from '../query';
import type { KeysQuery } from '../core-keys-contract';
import {
  actions,
  created,
  initial,
  key,
  keysSnapshot,
  keysTestOwner,
} from '../testing/core-keys-fixture';

const cleanups: (() => void)[] = [];

afterEach(() => {
  cleanups.splice(0).forEach((cleanup) => cleanup());
  vi.unstubAllGlobals();
});

function harness() {
  const identity = { status: 'authenticated' as const, owner: keysTestOwner, revision: 0 };
  const source = { getIdentity: () => identity, subscribe: () => () => {} };
  let current: ReturnType<typeof useAccountQueryScope> | undefined;
  function Capture() {
    const scope = useAccountQueryScope();
    useLayoutEffect(() => {
      current = scope;
    }, [scope]);
    return null;
  }
  function Provider({ children }: { children?: ReactNode }) {
    return (
      <ConsoleTestProvider>
        <AccountQueryProvider source={source}>
          <Capture />
          {children}
        </AccountQueryProvider>
      </ConsoleTestProvider>
    );
  }
  return {
    Provider,
    scope: () => {
      if (!current) throw new Error('No query scope');
      return current;
    },
  };
}

function RelatedConsumer({ input, seed }: { input: KeysQuery; seed?: KeysInitial }) {
  const read = useKeysQuery(input, seed);
  return (
    <>
      <output data-testid="related">{read.data?.items[0]?.name ?? 'No data'}</output>
      <button onClick={() => void read.refresh()}>Refresh related</button>
    </>
  );
}

async function submit(command: 'create' | 'revoke') {
  if (command === 'create') {
    fireEvent.click(screen.getByRole('button', { name: 'Create API key' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.change(within(dialog).getByLabelText('Key name'), {
      target: { value: 'Project' },
    });
    fireEvent.click(within(dialog).getByRole('button', { name: 'Create API key' }));
    await screen.findByText(created.data.secret);
  } else {
    fireEvent.click(screen.getByRole('button', { name: 'Revoke Production' }));
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Revoke key' }));
    await screen.findByText('API key revoked');
  }
}

function pageResult(page: number, name: string) {
  return { ok: true, data: { ...initial.data, page, items: [{ ...key, name }] } };
}

test.each([
  { command: 'create', variant: 'same key', input: {} },
  { command: 'create', variant: 'another page', input: { page: 2 } },
  { command: 'create', variant: 'another filter', input: { search: 'Production' } },
  { command: 'revoke', variant: 'same key', input: {} },
  { command: 'revoke', variant: 'another page', input: { page: 2 } },
  { command: 'revoke', variant: 'another filter', input: { search: 'Production' } },
] as const)(
  '$command does not leave an active consumer stale with $variant or refetch unrelated resources',
  async ({ command, input, variant }) => {
    let committed = false;
    const port = actions();
    vi.mocked(port.create).mockImplementation(() => {
      committed = true;
      return Promise.resolve(created);
    });
    vi.mocked(port.revoke).mockImplementation(() => {
      committed = true;
      return Promise.resolve({ ok: true, data: null });
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url) => {
      const parameters = new URL(
        url instanceof Request ? url.url : url.toString(),
        'https://oneaster.test',
      ).searchParams;
      const page = Number(parameters.get('page'));
      return Promise.resolve(
        Response.json(
          pageResult(
            page,
            `${parameters.get('search') ?? `Page ${page}`} ${committed ? 'after' : 'before'}`,
          ),
        ),
      );
    });
    vi.stubGlobal('fetch', fetcher);
    const { Provider, scope } = harness();
    const seed = keysSnapshot(initial);
    render(
      <Provider>
        <CoreKeysPage initial={seed} actions={port} apiOrigin={null} />
        <RelatedConsumer input={input} seed={seed} />
      </Provider>,
    );
    const relatedName =
      variant === 'another filter' ? 'Production' : `Page ${'page' in input ? input.page : 1}`;
    if (variant === 'same key') expect(fetcher).not.toHaveBeenCalled();
    else
      await waitFor(() =>
        expect(screen.getByTestId('related')).toHaveTextContent(`${relatedName} before`),
      );
    const unrelatedReads = vi.fn(() => Promise.resolve('updated'));
    const unrelatedKeys = [
      ['account', keysTestOwner.issuer, '42', 'billing', 'wallet'],
      ['account', keysTestOwner.issuer, '42', 'analytics'],
      keysQueryKey({ ...keysTestOwner, id: '99' }),
    ].map((queryKey) => accountQueryKey(scope().epoch, queryKey));
    for (const queryKey of unrelatedKeys) {
      const observer = new QueryObserver(scope().client, {
        queryKey,
        queryFn: unrelatedReads,
        initialData: 'unchanged',
        staleTime: Infinity,
      });
      cleanups.push(observer.subscribe(() => {}));
    }
    const inactive = accountQueryKey(scope().epoch, keysQueryKey(keysTestOwner, { page: 3 }));
    scope().client.setQueryData(inactive, { data: pageResult(3, 'Inactive').data });
    const before = fetcher.mock.calls.length;
    await submit(command);
    await waitFor(() =>
      expect(screen.getByTestId('related')).toHaveTextContent(`${relatedName} after`),
    );
    await waitFor(() => expect(screen.getAllByText('Page 1 after').length).toBeGreaterThan(0));
    expect(fetcher).toHaveBeenCalledTimes(before + (variant === 'same key' ? 1 : 2));
    expect(command === 'create' ? port.create : port.revoke).toHaveBeenCalledOnce();
    expect(scope().client.getQueryState(inactive)?.isInvalidated).toBe(true);
    expect(unrelatedReads).not.toHaveBeenCalled();
    for (const queryKey of unrelatedKeys) {
      expect(scope().client.getQueryData(queryKey)).toBe('unchanged');
      expect(scope().client.getQueryState(queryKey)?.isInvalidated).toBe(false);
    }
  },
);

test.each([false, true])(
  'creation replaces a pre-write in-flight keys read instead of accepting its old result; cached=$0',
  async (cached) => {
    const old = Promise.withResolvers<Response>();
    let committed = false;
    const port = actions();
    vi.mocked(port.create).mockImplementation(() => {
      committed = true;
      return Promise.resolve(created);
    });
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url) => {
      const page = Number(
        new URL(
          url instanceof Request ? url.url : url.toString(),
          'https://oneaster.test',
        ).searchParams.get('page'),
      );
      if (page === 2 && !committed) return old.promise;
      return Promise.resolve(Response.json(pageResult(page, `Page ${page} after`)));
    });
    vi.stubGlobal('fetch', fetcher);
    const { Provider } = harness();
    render(
      <Provider>
        <CoreKeysPage initial={keysSnapshot(initial)} actions={port} apiOrigin={null} />
        <RelatedConsumer
          input={{ page: 2 }}
          seed={
            cached ? keysSnapshot({ ...initial, data: { ...initial.data, page: 2 } }) : undefined
          }
        />
      </Provider>,
    );
    if (cached) fireEvent.click(screen.getByRole('button', { name: 'Refresh related' }));
    await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
    const oldSignal = fetcher.mock.calls[0][1]?.signal;
    await submit('create');
    await waitFor(() => expect(screen.getByTestId('related')).toHaveTextContent('Page 2 after'));
    expect(oldSignal?.aborted).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
    await act(async () => {
      old.resolve(Response.json(pageResult(2, 'Stale pre-write page')));
      await old.promise;
    });
    expect(screen.getByTestId('related')).toHaveTextContent('Page 2 after');
  },
);

test('keys invalidation with no active consumer performs no HTTP read', async () => {
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  render(<Provider />);
  const queryKey = accountQueryKey(scope().epoch, keysQueryKey(keysTestOwner, {}));
  scope().client.setQueryData(queryKey, { data: initial.data });
  await act(() => invalidateKeys(scope()));
  expect(scope().client.getQueryState(queryKey)?.isInvalidated).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
});

test('an old epoch invalidator cannot refresh the recovered account keys', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json(initial)));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = harness();
  render(
    <Provider>
      <RelatedConsumer input={{}} seed={keysSnapshot(initial)} />
    </Provider>,
  );
  const oldScope = scope();
  act(() => {
    const confirm = scope().rejectIdentity();
    confirm();
  });
  await waitFor(() => expect(screen.getByTestId('related')).toHaveTextContent('Production'));
  expect(fetcher).toHaveBeenCalledOnce();
  await act(() => invalidateKeys(oldScope));
  expect(fetcher).toHaveBeenCalledOnce();
  await act(() => invalidateKeys(scope()));
  expect(fetcher).toHaveBeenCalledTimes(2);
});
