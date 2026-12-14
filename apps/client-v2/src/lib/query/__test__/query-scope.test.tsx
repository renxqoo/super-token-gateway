import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { expect, test, vi } from 'vitest';
import { useQuery } from '@tanstack/react-query';
import {
  AccountQueryProvider,
  PublicQueryProvider,
  QueryFocusBridge,
  createQueryClient,
  useAccountQuery,
  useAccountQueryScope,
  usePublicQueryClient,
  type AccountInitialData,
  type AccountQueryIdentity,
} from '..';

const owner = { id: 'A', issuer: 'issuer-one' };

function sourceFixture(identity: AccountQueryIdentity) {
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

function fixture(initial: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 }) {
  const source = sourceFixture(initial);
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
  );
  return { source, wrapper };
}

function useValue(
  read: (identity: string, signal: AbortSignal) => Promise<string>,
  initialData?: AccountInitialData<string>,
) {
  const scope = useAccountQueryScope();
  const identity = JSON.stringify(scope.owner);
  const query = useAccountQuery({
    queryKey: ['account', scope.owner?.issuer, scope.owner?.id, 'value'],
    queryFn: ({ signal }) => read(identity, signal),
    staleTime: Infinity,
    initialData,
  });
  return { scope, query };
}

test('two account consumers share one in-flight read and removing one preserves the remaining read', async () => {
  const pending = Promise.withResolvers<string>();
  const read = vi.fn().mockReturnValue(pending.promise);
  const { wrapper: Wrapper } = fixture();
  function Value({ name }: { name: string }) {
    const { query } = useValue(read);
    return (
      <p>
        {name}:{query.data ?? 'pending'}
      </p>
    );
  }
  const values = render(
    <Wrapper>
      <Value name="first" />
      <Value name="second" />
    </Wrapper>,
  );
  values.rerender(
    <Wrapper>
      <Value name="first" />
    </Wrapper>,
  );
  expect(read).toHaveBeenCalledTimes(1);
  pending.resolve('shared value');
  expect(await screen.findByText('first:shared value')).toBeVisible();
});

test('identity switches cancel late reads and never restore A cache through A B A', async () => {
  const pending = Promise.withResolvers<string>();
  let oldSignal: AbortSignal | undefined;
  const read = vi.fn((identity: string, signal: AbortSignal) => {
    if (read.mock.calls.length === 1) {
      oldSignal = signal;
      return pending.promise;
    }
    return Promise.resolve(identity);
  });
  const { source, wrapper } = fixture();
  const view = renderHook(() => useValue(read), { wrapper });
  const oldClient = view.result.current.scope.client;
  const current = view.result.current.scope.capture();
  act(() => source.change({ status: 'authenticated', owner: { ...owner, id: 'B' }, revision: 1 }));
  expect(oldSignal?.aborted).toBe(true);
  expect(current()).toBe(false);
  pending.resolve('late A');
  await waitFor(() => expect(view.result.current.query.data).toContain('B'));
  expect(
    oldClient
      .getQueryCache()
      .getAll()
      .some((query) => query.state.data === 'late A'),
  ).toBe(false);
  act(() => source.change({ status: 'authenticated', owner, revision: 2 }));
  expect(view.result.current.query.data).toBeUndefined();
  await waitFor(() => expect(view.result.current.query.data).toContain('A'));
  expect(read).toHaveBeenCalledTimes(3);
  expect(view.result.current.scope.client).toBe(oldClient);
  expect(view.result.current.scope.epoch).toBe(2);
});

test('different providers and issuers with the same id never share a private read', async () => {
  const first = fixture();
  const second = fixture({
    status: 'authenticated',
    owner: { ...owner, issuer: 'issuer-two' },
    revision: 0,
  });
  const read = vi.fn((identity: string) => Promise.resolve(identity));
  const left = renderHook(() => useValue(read), { wrapper: first.wrapper });
  const right = renderHook(() => useValue(read), { wrapper: second.wrapper });
  await waitFor(() => expect(left.result.current.query.data).toContain('issuer-one'));
  await waitFor(() => expect(right.result.current.query.data).toContain('issuer-two'));
  expect(read).toHaveBeenCalledTimes(2);
  act(() =>
    first.source.change({
      status: 'authenticated',
      owner: { ...owner, issuer: 'issuer-two' },
      revision: 0,
    }),
  );
  expect(left.result.current.query.data).toBeUndefined();
  await waitFor(() => expect(left.result.current.query.data).toContain('issuer-two'));
  expect(read).toHaveBeenCalledTimes(3);
  expect(left.result.current.scope.client).not.toBe(right.result.current.scope.client);
});

test('restoring and unavailable hide private data while a confirmed renewal keeps the original client', async () => {
  const { source, wrapper } = fixture();
  const read = vi.fn(() => Promise.resolve('authorized value'));
  const view = renderHook(() => useValue(read), { wrapper });
  await waitFor(() => expect(view.result.current.query.data).toBe('authorized value'));
  const { client } = view.result.current.scope;
  const callback = view.result.current.scope.capture();
  act(() => source.change({ status: 'restoring', revision: 0 }));
  expect(view.result.current.query.data).toBeUndefined();
  expect(view.result.current.query.isLoading).toBe(false);
  expect(callback()).toBe(false);
  act(() => source.change({ status: 'unavailable', revision: 0 }));
  expect(view.result.current.query.data).toBeUndefined();
  act(() => source.change({ status: 'authenticated', owner, revision: 0 }));
  expect(view.result.current.query.data).toBe('authorized value');
  expect(view.result.current.scope.client).toBe(client);
  expect(callback()).toBe(true);
  expect(read).toHaveBeenCalledTimes(1);
});

test('logout and same-owner login dispose the old cache and reject old write callbacks', async () => {
  const { source, wrapper } = fixture();
  const read = vi.fn().mockResolvedValueOnce('old session').mockResolvedValue('new session');
  const view = renderHook(() => useValue(read), { wrapper });
  await waitFor(() => expect(view.result.current.query.data).toBe('old session'));
  const callback = view.result.current.scope.capture();
  const oldClient = view.result.current.scope.client;
  act(() => source.change({ status: 'anonymous', revision: 1 }));
  expect(view.result.current.query.data).toBeUndefined();
  act(() => source.change({ status: 'authenticated', owner, revision: 2 }));
  expect(view.result.current.query.data).toBeUndefined();
  await waitFor(() => expect(view.result.current.query.data).toBe('new session'));
  expect(callback()).toBe(false);
  expect(
    oldClient
      .getQueryCache()
      .getAll()
      .some((query) => query.state.data === 'old session'),
  ).toBe(false);
});

test('fresh matching SSR data waits for owner confirmation and keeps its actual timestamp without a duplicate read', () => {
  const { source, wrapper } = fixture({ status: 'restoring', revision: 0 });
  const read = vi.fn(() => Promise.resolve('network'));
  const payload = { owner, data: 'SSR data', dataUpdatedAt: Date.now() - 1000 };
  const view = renderHook(() => useValue(read, payload), { wrapper });
  expect(view.result.current.query.data).toBeUndefined();
  act(() => source.change({ status: 'authenticated', owner, revision: 1 }));
  expect(view.result.current.query.data).toBe('SSR data');
  expect(view.result.current.query.dataUpdatedAt).toBe(payload.dataUpdatedAt);
  expect(read).not.toHaveBeenCalled();
});

test('mismatched SSR owner is ignored and expired SSR data is refreshed using the real timestamp', async () => {
  const { wrapper } = fixture();
  const read = vi.fn(() => Promise.resolve('fresh'));
  const view = renderHook(
    () =>
      useAccountQuery({
        queryKey: ['value'],
        queryFn: read,
        staleTime: 100,
        initialData: { owner, data: 'old', dataUpdatedAt: Date.now() - 1000 },
      }),
    { wrapper },
  );
  expect(view.result.current.data).toBe('old');
  await waitFor(() => expect(view.result.current.data).toBe('fresh'));
  const wrong = renderHook(
    () =>
      useAccountQuery({
        queryKey: ['wrong'],
        queryFn: read,
        staleTime: Infinity,
        initialData: { owner: { id: 'other' }, data: 'wrong owner', dataUpdatedAt: Date.now() },
      }),
    { wrapper },
  );
  expect(wrong.result.current.data).toBeUndefined();
  await waitFor(() => expect(wrong.result.current.data).toBe('fresh'));
});

test('old SSR payload first mounted after logout and same-owner login cannot revive the old session', async () => {
  const { source, wrapper } = fixture();
  const payload = { owner, data: 'old SSR payload', dataUpdatedAt: Date.now() };
  const read = vi.fn(() => Promise.resolve('new session'));
  const view = renderHook(
    ({ mounted }) => {
      const scope = useAccountQueryScope();
      const query = useAccountQuery({
        queryKey: ['late'],
        queryFn: read,
        enabled: mounted,
        initialData: mounted ? payload : undefined,
        staleTime: Infinity,
      });
      return { scope, query };
    },
    { wrapper, initialProps: { mounted: false } },
  );
  act(() => source.change({ status: 'anonymous', revision: 1 }));
  act(() => source.change({ status: 'authenticated', owner, revision: 2 }));
  view.rerender({ mounted: true });
  expect(view.result.current.query.data).toBeUndefined();
  await waitFor(() => expect(view.result.current.query.data).toBe('new session'));
});

test('StrictMode keeps one active scope and unmount cancels pending private reads', async () => {
  const { source } = fixture();
  const pending = Promise.withResolvers<string>();
  let signal: AbortSignal | undefined;
  const view = renderHook(
    () =>
      useValue((_identity, next) => {
        signal = next;
        return pending.promise;
      }),
    {
      wrapper: ({ children }) => (
        <StrictMode>
          <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
        </StrictMode>
      ),
    },
  );
  const { client } = view.result.current.scope;
  view.unmount();
  await Promise.resolve();
  expect(signal?.aborted).toBe(true);
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  pending.resolve('late');
});

test('StrictMode effect reattachment still reads and removing one provider does not retire another', async () => {
  const first = fixture();
  const second = fixture();
  const read = vi.fn(() => Promise.resolve('still active'));
  const left = renderHook(() => useValue(read), {
    wrapper: ({ children }) => (
      <StrictMode>
        <first.wrapper>{children}</first.wrapper>
      </StrictMode>
    ),
  });
  const right = renderHook(() => useValue(read), { wrapper: second.wrapper });
  await waitFor(() => expect(left.result.current.query.data).toBe('still active'));
  await waitFor(() => expect(right.result.current.query.data).toBe('still active'));
  const { client } = right.result.current.scope;
  left.unmount();
  await Promise.resolve();
  expect(right.result.current.scope.capture()()).toBe(true);
  await act(() => client.invalidateQueries());
  expect(right.result.current.query.data).toBe('still active');
});

test('public queries remain independent during restoring and repeated window focus refreshes active queries', async () => {
  const { wrapper: Account } = fixture({ status: 'restoring', revision: 0 });
  const read = vi.fn().mockResolvedValue('public');
  const view = renderHook(
    () => {
      const client = usePublicQueryClient();
      return useQuery(
        { queryKey: ['public'], queryFn: read, refetchOnWindowFocus: true, staleTime: 0 },
        client,
      );
    },
    {
      wrapper: ({ children }) => (
        <Account>
          <PublicQueryProvider>
            <StrictMode>
              <QueryFocusBridge />
            </StrictMode>
            {children}
          </PublicQueryProvider>
        </Account>
      ),
    },
  );
  await waitFor(() => expect(view.result.current.data).toBe('public'));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(2));
  act(() => {
    window.dispatchEvent(new Event('focus'));
  });
  await waitFor(() => expect(read).toHaveBeenCalledTimes(3));
  view.unmount();
  window.dispatchEvent(new Event('focus'));
  expect(read).toHaveBeenCalledTimes(3);
});

test('separate server-request clients cannot read each other private data', () => {
  const first = createQueryClient();
  const second = createQueryClient();
  first.setQueryData(['account', owner.id, 'value'], 'private A');
  expect(second.getQueryData(['account', owner.id, 'value'])).toBeUndefined();
  first.clear();
  second.clear();
});

test('account hooks fail clearly without an explicit provider', () => {
  expect(() => renderHook(useAccountQueryScope)).toThrow('Account query context is unavailable');
});

test('explicit private refetch while restoring cannot start a request or expose retained account data', async () => {
  const { source, wrapper } = fixture();
  const read = vi.fn().mockResolvedValue('authorized');
  const view = renderHook(() => useValue(read), { wrapper });
  await waitFor(() => expect(view.result.current.query.data).toBe('authorized'));
  act(() => source.change({ status: 'restoring', revision: 0 }));
  await act(() => view.result.current.query.refetch());
  expect(view.result.current.query.data).toBeUndefined();
  expect(view.result.current.query.error).toBeNull();
  expect(read).toHaveBeenCalledTimes(1);
});

test('a captured account callback remains rejected when invoked after another identity is active', () => {
  const { source, wrapper } = fixture();
  const view = renderHook(() => useAccountQueryScope(), { wrapper });
  const oldScope = view.result.current;
  act(() =>
    source.change({
      status: 'authenticated',
      owner: { id: 'B', issuer: 'issuer-one' },
      revision: 1,
    }),
  );
  expect(oldScope.capture()()).toBe(false);
  expect(view.result.current.capture()()).toBe(true);
});

test('identity denial pauses every consumer and old SSR cannot seed after same-owner confirmation', async () => {
  const read = vi.fn().mockResolvedValue('freshly authorized');
  const { source, wrapper } = fixture();
  const initialData = { owner, data: 'old SSR', dataUpdatedAt: Date.now() };
  const view = renderHook(() => useValue(read, initialData), { wrapper });
  let confirm: () => void;
  act(() => {
    confirm = view.result.current.scope.rejectIdentity();
  });
  expect(view.result.current.query.data).toBeUndefined();
  expect(view.result.current.scope.enabled).toBe(false);
  act(() => source.change({ status: 'authenticated', owner, revision: 0 }));
  expect(read).not.toHaveBeenCalled();
  act(() => confirm());
  await waitFor(() => expect(view.result.current.query.data).toBe('freshly authorized'));
  expect(read).toHaveBeenCalledOnce();
});
