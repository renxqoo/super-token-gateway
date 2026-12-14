import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { accountQueryKey } from '../../../lib/query';
import { usePlaygroundHistory, usePlaygroundGeneration } from '../history-query';
import type { HistoryScope } from '../history-contract';
import { historyQueryKey } from '../history-query-state';
import { createPlaygroundQueryHarness } from '../testing/query-provider';
import { fetchURL, scope, summary, generation } from './history-fixture';

function page(ids: string[], next_cursor: string | null = null, prompt = 'Original prompt') {
  return Response.json({
    items: ids.map((id) => summary({ id, request_id: id, artifacts: [], prompt_excerpt: prompt })),
    next_cursor,
  });
}
afterEach(() => vi.unstubAllGlobals());
function fixture() {
  return createPlaygroundQueryHarness(scope.identity);
}

test('overlapping pages keep stable order and the newer page replaces the same ID', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page(['r1', 'r2'], 'a'))
    .mockResolvedValueOnce(page(['r2', 'r3'], null, 'Updated'));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundHistory(scope), { wrapper: f.Provider });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('ready'));
  await act(async () => {
    await result.current.loadMore();
  });
  await waitFor(() => expect(result.current.snapshot.items).toHaveLength(3));
  expect(
    result.current.snapshot.items.map(({ id, prompt_excerpt }) => [id, prompt_excerpt]),
  ).toEqual([
    ['r1', 'Original prompt'],
    ['r2', 'Updated'],
    ['r3', 'Updated'],
  ]);
  expect(
    new URL(fetchURL(fetcher.mock.calls[1][0]), 'https://oneaster.example').searchParams.get(
      'cursor',
    ),
  ).toBe('a');
});

test('failed next page retains items and cursor and manual retry requests the same position', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page(['r1'], 'a'))
    .mockResolvedValueOnce(new Response(null, { status: 502 }))
    .mockResolvedValueOnce(page(['r2']));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundHistory(scope), { wrapper: f.Provider });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('ready'));
  await act(async () => {
    await result.current.loadMore();
  });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('error'));
  expect(result.current.snapshot).toMatchObject({
    phase: 'error',
    nextCursor: 'a',
    error: { status: 502 },
    loadingMore: false,
  });
  expect(result.current.snapshot.items.map(({ id }) => id)).toEqual(['r1']);
  await act(async () => {
    await result.current.loadMore();
  });
  await waitFor(() => expect(result.current.snapshot.items).toHaveLength(2));
  expect(result.current.snapshot.items.map(({ id }) => id)).toEqual(['r1', 'r2']);
  expect(
    fetcher.mock.calls
      .slice(1)
      .map(([input]) =>
        new URL(fetchURL(input), 'https://oneaster.example').searchParams.get('cursor'),
      ),
  ).toEqual(['a', 'a']);
});

test('failed refresh preserves authorized history while transient HTTP has at most one retry', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page(['r1']))
    .mockImplementation(() => Promise.resolve(new Response(null, { status: 503 })));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundHistory(scope), { wrapper: f.Provider });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('ready'));
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('error'));
  expect(result.current.snapshot).toMatchObject({ phase: 'error', error: { status: 503 } });
  expect(result.current.snapshot.items.map(({ id }) => id)).toEqual(['r1']);
  expect(fetcher).toHaveBeenCalledTimes(3);
});

test('two consumers share the same in-flight read and removing one leaves the other alive', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result, rerender } = renderHook(
    ({ first }) => ({ a: usePlaygroundHistory(scope, first), b: usePlaygroundHistory(scope) }),
    { wrapper: f.Provider, initialProps: { first: true } },
  );
  act(() => {
    void result.current.a.refresh();
    void result.current.b.refresh();
    void result.current.b.loadMore();
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  rerender({ first: false });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await act(async () => {
    pending.resolve(page(['r1']));
    await pending.promise;
  });
  await waitFor(() => expect(result.current.b.snapshot.items).toHaveLength(1));
});

test('cycling cursor is rejected with prior pages intact and refetch validates only its new page chain', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(page(['r1'], 'a'))
    .mockResolvedValueOnce(page(['r2'], 'b'))
    .mockResolvedValueOnce(page(['r3'], 'a'))
    .mockResolvedValueOnce(page(['new1'], 'b'))
    .mockResolvedValueOnce(page(['new2'], null));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundHistory(scope), { wrapper: f.Provider });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('ready'));
  await act(async () => {
    await result.current.loadMore();
  });
  await waitFor(() => expect(result.current.snapshot.nextCursor).toBe('b'));
  await act(async () => {
    await result.current.loadMore();
  });
  await waitFor(() => expect(result.current.snapshot.phase).toBe('error'));
  expect(result.current.snapshot).toMatchObject({
    phase: 'error',
    error: { status: 502 },
    nextCursor: 'b',
  });
  await waitFor(() => expect(result.current.snapshot.items).toHaveLength(2));
  expect(result.current.snapshot.items.map(({ id }) => id)).toEqual(['r1', 'r2']);
  await act(async () => {
    await result.current.refresh();
  });
  await waitFor(() => expect(result.current.snapshot.items[0]?.id).toBe('new1'));
  expect(result.current.snapshot.items.map(({ id }) => id)).toEqual(['new1', 'new2']);
  expect(result.current.snapshot.error).toBeNull();
});

test.each([
  { ...scope, identity: { ...scope.identity, id: '43' } },
  { ...scope, identity: { ...scope.identity, issuer: 'https://other.example' } },
  { ...scope, expectedModelId: 'other/model' },
  { ...scope, kind: 'video' as const },
  null,
])(
  'changing target cancels old reads and a late response cannot enter the new scope: %j',
  async (next) => {
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const f = fixture();
    const initialProps: { target: HistoryScope | null } = { target: scope };
    const { result, rerender } = renderHook(
      ({ target }: { target: HistoryScope | null }) => usePlaygroundHistory(target),
      {
        wrapper: f.Provider,
        initialProps,
      },
    );
    rerender({ target: next });
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve(page(['old']));
      await pending.promise;
    });
    expect(result.current.snapshot.items).toEqual([]);
  },
);

test('owner A to B to A clears prior cache, epoch and late callbacks', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(page(['r1'])));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundHistory(scope), { wrapper: f.Provider });
  await waitFor(() => expect(result.current.snapshot.items).toHaveLength(1));
  const old = result.current.refresh;
  act(() =>
    f.identity({ status: 'authenticated', owner: { ...scope.identity, id: '43' }, revision: 1 }),
  );
  expect(result.current.snapshot.items).toEqual([]);
  await act(async () => {
    await old();
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  act(() => f.identity({ status: 'authenticated', owner: scope.identity, revision: 2 }));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  expect(f.scope().epoch).toBe(2);
});

test('off-screen cancellation is silent and inactive invalidation never reads', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result, rerender, unmount } = renderHook(
    ({ active }) => usePlaygroundHistory(scope, active),
    { wrapper: f.Provider, initialProps: { active: true } },
  );
  rerender({ active: false });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  expect(result.current.snapshot.error).toBeNull();
  const account = f.scope();
  await act(async () => {
    await account.client.invalidateQueries({
      queryKey: accountQueryKey(account.epoch, historyQueryKey(scope)),
    });
  });
  expect(fetcher).toHaveBeenCalledTimes(1);
  unmount();
  pending.resolve(page(['late']));
});

test('detail JSON is validated before cache acceptance and no binary input is stored', async () => {
  const detail = generation({
    artifacts: [],
    input: { prompt: 'Original', settings: {}, reference_assets: [] },
  });
  const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json(detail));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const { result } = renderHook(() => usePlaygroundGeneration(scope, detail.id), {
    wrapper: f.Provider,
  });
  await waitFor(() => expect(result.current.data?.input?.prompt).toBe('Original'));
  expect(
    JSON.stringify(
      f
        .scope()
        .client.getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    ),
  ).toContain('Original');
  expect(f.scope().client.getMutationCache().getAll()).toHaveLength(0);
  expect(fetcher.mock.calls[0][1]).toMatchObject({
    method: 'GET',
    cache: 'no-store',
    credentials: 'same-origin',
  });
});

test('an old manual callback cannot read a new target or continue after unmount', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation(() => Promise.resolve(page([])));
  vi.stubGlobal('fetch', fetcher);
  const f = fixture();
  const view = renderHook(({ locale }) => usePlaygroundHistory({ ...scope, locale }), {
    wrapper: f.Provider,
    initialProps: { locale: 'en' },
  });
  await waitFor(() => expect(view.result.current.snapshot.phase).toBe('ready'));
  const old = view.result.current.refresh;
  view.rerender({ locale: 'fr' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(view.result.current.snapshot.phase).toBe('ready'));
  await act(async () => {
    await old();
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
  const current = view.result.current.refresh;
  view.unmount();
  await current();
  expect(fetcher).toHaveBeenCalledTimes(2);
});
