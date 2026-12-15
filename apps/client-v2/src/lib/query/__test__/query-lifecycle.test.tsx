import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { StrictMode, useEffect, useState, type ReactNode } from 'react';
import { afterEach, expect, test, vi } from 'vitest';
import { useQuery, type QueryClient } from '@tanstack/react-query';
import {
  createQueryClient,
  disposeQueryClient,
  AccountQueryProvider,
  PublicQueryProvider,
  useAccountQuery,
  useAccountQueryScope,
  usePublicQueryClient,
  type AccountQueryIdentity,
} from '..';

afterEach(() => vi.useRealTimers());

function fixture() {
  let current: QueryClient | undefined;
  const read = vi.fn().mockResolvedValue('unexpected read');
  function Prefetch() {
    const client = usePublicQueryClient();
    useEffect(() => {
      current = client;
    }, [client]);
    useState(() => {
      client.setQueryData(['prefetched'], 'published');
      client.getMutationCache().build(client, { mutationKey: ['command'], gcTime: Infinity });
      return true;
    });
    const result = useQuery(
      { queryKey: ['prefetched'], queryFn: read, staleTime: Infinity },
      client,
    );
    return <p>{result.data}</p>;
  }
  return {
    Prefetch,
    read,
    client: () => {
      if (!current) throw new Error('Missing query client');
      return current;
    },
  };
}

test('public provider unmount releases prefetched query and mutation caches', async () => {
  const f = fixture();
  const view = render(
    <PublicQueryProvider>
      <f.Prefetch />
    </PublicQueryProvider>,
  );
  const signals: AbortSignal[] = [];
  void f
    .client()
    .fetchQuery({
      queryKey: ['in-flight'],
      queryFn: ({ signal }) => {
        signals.push(signal);
        return new Promise(() => {});
      },
    })
    .catch(() => {});
  expect(f.client().getQueryData(['prefetched'])).toBe('published');
  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(f.client().getQueryCache().getAll()).toHaveLength(0);
  expect(f.client().getMutationCache().getAll()).toHaveLength(0);
  expect(signals[0]?.aborted).toBe(true);
});

test('StrictMode effect remount preserves a fresh public prefetch without duplicate reads', async () => {
  const f = fixture();
  const view = render(
    <StrictMode>
      <PublicQueryProvider>
        <f.Prefetch />
      </PublicQueryProvider>
    </StrictMode>,
  );
  await waitFor(() => expect(screen.getByText('published')).toBeVisible());
  expect(f.client().getQueryData(['prefetched'])).toBe('published');
  expect(f.read).not.toHaveBeenCalled();
  view.unmount();
  await act(async () => {
    await Promise.resolve();
  });
  expect(f.client().getQueryCache().getAll()).toHaveLength(0);
});

test('disposing a pending read releases delayed GC without clearing a new epoch on the same client', async () => {
  vi.useFakeTimers();
  const client = createQueryClient();
  let signal: AbortSignal | undefined;
  void client
    .fetchQuery({
      queryKey: ['old-epoch'],
      gcTime: 300000,
      queryFn: ({ signal: current }) => {
        signal = current;
        return new Promise(() => {});
      },
    })
    .catch(() => {});
  disposeQueryClient(client);
  expect(signal?.aborted).toBe(true);
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
  client.setQueryDefaults(['new-epoch'], { gcTime: Infinity });
  client.setQueryData(['new-epoch'], 'current account data');
  for (let turn = 0; turn < 10; turn++) await Promise.resolve();
  expect(vi.getTimerCount()).toBe(0);
  expect(client.getQueryData(['new-epoch'])).toBe('current account data');
  disposeQueryClient(client);
});

test('public provider unmount leaves no delayed GC timer after cancelling a pending read', async () => {
  vi.useFakeTimers();
  let signal: AbortSignal | undefined;
  function Pending() {
    useQuery({
      queryKey: ['pending'],
      gcTime: 300000,
      queryFn: ({ signal: current }) => {
        signal = current;
        return new Promise(() => {});
      },
    });
    return null;
  }
  const view = render(
    <PublicQueryProvider>
      <Pending />
    </PublicQueryProvider>,
  );
  view.unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(signal?.aborted).toBe(true);
  expect(vi.getTimerCount()).toBe(0);
});

test('account switching releases cancelled GC while preserving the new account read', async () => {
  vi.useFakeTimers();
  let identity: AccountQueryIdentity = {
    status: 'authenticated',
    owner: { id: 'first' },
    revision: 0,
  };
  const listeners = new Set<() => void>();
  const source = {
    getIdentity: () => identity,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => {
        listeners.delete(notify);
      };
    },
  };
  const signals: AbortSignal[] = [];
  const old = Promise.withResolvers<string>();
  const current = Promise.withResolvers<string>();
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
  );
  const view = renderHook(
    () => {
      const scope = useAccountQueryScope();
      const query = useAccountQuery({
        queryKey: ['account', scope.owner?.id, 'value'],
        gcTime: 300000,
        queryFn({ signal }) {
          signals.push(signal);
          return scope.owner?.id === 'first' ? old.promise : current.promise;
        },
      });
      return { scope, query };
    },
    { wrapper },
  );
  const { client } = view.result.current.scope;
  act(() => {
    identity = { status: 'authenticated', owner: { id: 'second' }, revision: 1 };
    for (const notify of listeners) notify();
  });
  expect(signals[0]?.aborted).toBe(true);
  expect(signals[1]?.aborted).toBe(false);
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(vi.getTimerCount()).toBe(0);
  expect(signals[1]?.aborted).toBe(false);
  await act(async () => {
    old.resolve('old account data');
    current.resolve('current account data');
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(view.result.current.query.data).toBe('current account data');
  expect(client.getQueryCache().getAll()).toHaveLength(1);
  view.unmount();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(0);
  });
  expect(client.getQueryCache().getAll()).toHaveLength(0);
  expect(vi.getTimerCount()).toBe(0);
});
