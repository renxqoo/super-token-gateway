import { act, renderHook, waitFor } from '@testing-library/react';
import { keepPreviousData } from '@tanstack/react-query';
import { type ReactNode } from 'react';
import { expect, test, vi } from 'vitest';
import {
  AccountQueryProvider,
  useAccountQuery,
  useAccountQueryScope,
  type AccountQueryIdentity,
} from '..';

const owner = { id: 'A', issuer: 'one' };

function fixture() {
  let identity: AccountQueryIdentity = { status: 'authenticated', owner, revision: 0 };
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
  return {
    change: (next: AccountQueryIdentity) => {
      identity = next;
      act(() => {
        for (const notify of listeners) notify();
      });
    },
    wrapper: ({ children }: { children: ReactNode }) => (
      <AccountQueryProvider source={source}>{children}</AccountQueryProvider>
    ),
  };
}

function usePage(
  read: () => Promise<string>,
  page = 1,
  placeholderData: typeof keepPreviousData<string> | string = keepPreviousData,
) {
  const scope = useAccountQueryScope();
  const query = useAccountQuery({
    queryKey: ['account', scope.owner?.issuer, scope.owner?.id, 'pages', page],
    queryFn: read,
    staleTime: Infinity,
    placeholderData,
  });
  return { scope, query };
}

test('keepPreviousData never exposes completed A or B data during pending A B A identity switches', async () => {
  const nextB = Promise.withResolvers<string>();
  const nextA = Promise.withResolvers<string>();
  const read = vi
    .fn()
    .mockResolvedValueOnce('PRIVATE A')
    .mockReturnValueOnce(nextB.promise)
    .mockReturnValueOnce(nextA.promise);
  const { wrapper, change } = fixture();
  const view = renderHook(() => usePage(read), { wrapper });
  await waitFor(() => expect(view.result.current.query.data).toBe('PRIVATE A'));
  const { client } = view.result.current.scope;
  change({ status: 'authenticated', owner: { ...owner, id: 'B' }, revision: 1 });
  expect(view.result.current.query).toMatchObject({
    data: undefined,
    status: 'pending',
    isPlaceholderData: false,
  });
  nextB.resolve('PRIVATE B');
  await waitFor(() => expect(view.result.current.query.data).toBe('PRIVATE B'));
  change({ status: 'authenticated', owner, revision: 2 });
  expect(view.result.current.query).toMatchObject({
    data: undefined,
    status: 'pending',
    isPlaceholderData: false,
  });
  nextA.resolve('NEW A');
  await waitFor(() => expect(view.result.current.query.data).toBe('NEW A'));
  expect(view.result.current.scope.client).toBe(client);
  expect(view.result.current.scope.epoch).toBe(2);
  expect(read).toHaveBeenCalledTimes(3);
  expect(
    client
      .getQueryCache()
      .getAll()
      .map((query) => query.state.data),
  ).toEqual(['NEW A']);
});

test.each(['function', 'static'] as const)(
  '%s placeholders cannot revive a completed same-owner session after logout and login',
  async (kind) => {
    const next = Promise.withResolvers<string>();
    const read = vi.fn().mockResolvedValueOnce('PRIVATE A').mockReturnValue(next.promise);
    const { wrapper, change } = fixture();
    const view = renderHook(
      () => usePage(read, 1, kind === 'function' ? keepPreviousData : 'PRIVATE A'),
      { wrapper },
    );
    await waitFor(() =>
      expect(view.result.current.query).toMatchObject({
        data: 'PRIVATE A',
        isPlaceholderData: false,
      }),
    );
    const callback = view.result.current.scope.capture();
    change({ status: 'anonymous', revision: 1 });
    expect(view.result.current.query.data).toBeUndefined();
    change({ status: 'authenticated', owner, revision: 2 });
    expect(view.result.current.query).toMatchObject({
      data: undefined,
      status: 'pending',
      isPlaceholderData: false,
    });
    expect(callback()).toBe(false);
    next.resolve('NEW A');
    await waitFor(() => expect(view.result.current.query.data).toBe('NEW A'));
  },
);

test.each([
  { status: 'authenticated', owner: { ...owner, issuer: 'two' }, revision: 0 },
  { status: 'authenticated', owner, revision: 1 },
] satisfies AccountQueryIdentity[])(
  'placeholder scope rejects an issuer or revision boundary: %j',
  async (identity) => {
    const next = Promise.withResolvers<string>();
    const read = vi.fn().mockResolvedValueOnce('PRIVATE A').mockReturnValue(next.promise);
    const { wrapper, change } = fixture();
    const view = renderHook(() => usePage(read), { wrapper });
    await waitFor(() => expect(view.result.current.query.data).toBe('PRIVATE A'));
    change(identity);
    expect(view.result.current.query).toMatchObject({
      data: undefined,
      status: 'pending',
      isPlaceholderData: false,
    });
    next.resolve('REAUTHORIZED');
    await waitFor(() => expect(view.result.current.query.data).toBe('REAUTHORIZED'));
  },
);

test.each(['function', 'static'] as const)(
  '%s placeholders keep a previous page only in a confirmed scope and restoring hides it',
  async (kind) => {
    const next = Promise.withResolvers<string>();
    const read = vi.fn().mockResolvedValueOnce('PAGE ONE').mockReturnValue(next.promise);
    const { wrapper, change } = fixture();
    const view = renderHook(
      ({ page }) => usePage(read, page, kind === 'function' ? keepPreviousData : 'PAGE ONE'),
      { wrapper, initialProps: { page: 1 } },
    );
    await waitFor(() =>
      expect(view.result.current.query).toMatchObject({
        data: 'PAGE ONE',
        isPlaceholderData: false,
      }),
    );
    view.rerender({ page: 2 });
    expect(view.result.current.query).toMatchObject({
      data: 'PAGE ONE',
      isPlaceholderData: true,
      isFetching: true,
    });
    const { client, epoch } = view.result.current.scope;
    change({ status: 'restoring', revision: 0 });
    expect(view.result.current.query).toMatchObject({
      data: undefined,
      error: null,
      status: 'pending',
      fetchStatus: 'idle',
      isPlaceholderData: false,
    });
    change({ status: 'authenticated', owner, revision: 0 });
    expect(view.result.current.query).toMatchObject({ data: 'PAGE ONE', isPlaceholderData: true });
    expect(view.result.current.scope.client).toBe(client);
    expect(view.result.current.scope.epoch).toBe(epoch);
    next.resolve('PAGE TWO');
    await waitFor(() => expect(view.result.current.query.data).toBe('PAGE TWO'));
  },
);

test('a static placeholder without a verified previous query cannot expose account data on mount', () => {
  const { wrapper } = fixture();
  const view = renderHook(
    () => usePage(() => new Promise<string>(() => {}), 1, 'UNBOUND PRIVATE DATA'),
    { wrapper },
  );
  expect(view.result.current.query).toMatchObject({
    data: undefined,
    status: 'pending',
    isPlaceholderData: false,
  });
});
