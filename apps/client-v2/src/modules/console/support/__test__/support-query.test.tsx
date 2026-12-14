import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { focusManager } from '@tanstack/react-query';
import { accountQueryKey } from '../../../../lib/query';
import {
  useSupportBootstrap,
  useSupportDetail,
  useSupportList,
  useSupportReferences,
  supportDetailQueryKey,
  supportListQueryKey,
  invalidateSupport,
} from '../query';
import { supportHarness } from '../testing/query-harness';
import {
  bootstrap,
  bootstrapInitial,
  conversation,
  detailInitial,
  listInitial,
  owner,
  ticket,
  ticketId,
} from '../testing/support-fixture';
import { SupportReferencePicker } from '../support-reference-picker';

const list = { items: [ticket], total: 1, page: 1, size: 20 };
afterEach(() => {
  vi.unstubAllGlobals();
  focusManager.setFocused(undefined);
});

test('fresh bootstrap, list and detail SSR data hydrate without HTTP and matching observers share a refresh', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: conversation })));
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const seed = detailInitial({ ok: true, data: conversation });
  const boot = bootstrapInitial({ ok: true, data: bootstrap });
  const listing = listInitial({ ok: true, data: list });
  const view = renderHook(
    () => ({
      boot: useSupportBootstrap(boot),
      list: useSupportList('user', { page: 1, size: 20 }, { initial: listing }),
      first: useSupportDetail('user', { id: ticketId, page: 1 }, { initial: seed }),
      second: useSupportDetail('user', { id: ticketId, page: 1 }, { initial: seed }),
    }),
    { wrapper: Provider },
  );
  expect(view.result.current.first.data?.ticket.title).toBe(ticket.title);
  expect(view.result.current.list.data?.items[0].id).toBe(ticketId);
  expect(view.result.current.boot.data?.capabilities.enabled).toBe(true);
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    void view.result.current.first.refresh();
    void view.result.current.second.refresh();
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  await waitFor(() => expect(view.result.current.first.isFetching).toBe(false));
  expect(view.result.current.second.data?.ticket.id).toBe(ticketId);
  expect(fetcher.mock.calls[0][1]).toMatchObject({ cache: 'no-store', credentials: 'same-origin' });
});

test('mode, filters and page never reuse a mismatched SSR seed and obsolete reads are cancelled', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { ...list, page: 2, items: [{ ...ticket, title: 'Page two only' }] },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const seed = listInitial({ ok: true, data: list });
  const view = renderHook(
    ({ page }) =>
      useSupportList(
        'admin',
        { page, size: 20, status: 'closed', user_id: '6' },
        { initial: seed },
      ),
    { wrapper: Provider, initialProps: { page: 1 } },
  );
  expect(view.result.current.data).toBeUndefined();
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  view.rerender({ page: 2 });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await waitFor(() => expect(view.result.current.data?.items[0].title).toBe('Page two only'));
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: list }));
    await pending.promise;
  });
  expect(view.result.current.data?.page).toBe(2);
  const [, [url]] = fetcher.mock.calls;
  expect(url instanceof Request ? url.url : url.toString()).toContain(
    'mode=admin&page=2&size=20&status=closed&user_id=6',
  );
});

test('forbidden details disappear, stop automatic focus and reconnect reads, and only explicit success restores them', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, data: conversation }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const seed = detailInitial({ ok: true, data: conversation });
  const view = renderHook(
    () => useSupportDetail('user', { id: ticketId, page: 1 }, { initial: seed }),
    { wrapper: Provider },
  );
  act(() => {
    void view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.error?.kind).toBe('forbidden'));
  expect(view.result.current.data).toBeUndefined();
  expect(
    JSON.stringify(
      scope()
        .client.getQueryCache()
        .getAll()
        .map((query) => query.state.data),
    ),
  ).not.toContain(ticket.title);
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
    window.dispatchEvent(new Event('online'));
  });
  expect(fetcher).toHaveBeenCalledOnce();
  act(() => {
    void view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.data?.ticket.id).toBe(ticketId));
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('a temporary read failure retains authorized content and a mismatched ticket response cannot replace it', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({ ok: false, error: { kind: 'network' } }, { status: 503 }),
    )
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: {
          ...conversation,
          ticket: { ...ticket, id: '00000000-0000-4000-8000-000000000099' },
        },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const seed = detailInitial({ ok: true, data: conversation });
  const view = renderHook(
    () => useSupportDetail('user', { id: ticketId, page: 1 }, { initial: seed }),
    { wrapper: Provider },
  );
  act(() => {
    void view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.error?.kind).toBe('network'));
  expect(view.result.current.data?.ticket.id).toBe(ticketId);
  act(() => {
    void view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.error?.kind).toBe('invalid-response'));
  expect(view.result.current.data?.ticket.id).toBe(ticketId);
});

test('references wait for explicit search and type or search changes cannot reveal the preceding result', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { items: [{ type: 'task', id: 'task-one' }], total: 1, page: 1, size: 20 },
      }),
    )
    .mockReturnValueOnce(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const view = renderHook(({ input }) => useSupportReferences(input), {
    wrapper: Provider,
    initialProps: {
      input: null as { type: 'task' | 'request'; search: string; page: number } | null,
    },
  });
  expect(fetcher).not.toHaveBeenCalled();
  view.rerender({ input: { type: 'task', search: '', page: 1 } });
  await waitFor(() => expect(view.result.current.data?.items[0].id).toBe('task-one'));
  view.rerender({ input: { type: 'request', search: 'other', page: 2 } });
  expect(view.result.current.data).toBeUndefined();
  await act(async () => {
    pending.resolve(
      Response.json({
        ok: true,
        data: { items: [{ type: 'task', id: 'wrong-type' }], total: 1, page: 2, size: 20 },
      }),
    );
    await pending.promise;
  });
  await waitFor(() => expect(view.result.current.error?.kind).toBe('invalid-response'));
  expect(view.result.current.data).toBeUndefined();
});

test('reference picker displays search and pagination errors through the shared query boundary', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 }));
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  render(
    <Provider>
      <SupportReferencePicker value={undefined} onChange={vi.fn()} disabled={false} />
    </Provider>,
  );
  expect(fetcher).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button', { name: 'Search' }));
  await screen.findByRole('alert');
  expect(screen.queryByRole('combobox', { name: 'Choose a record' })).toBeNull();
});

test('write confirmation refreshes all related active pages while inactive and unrelated resources stay untouched', async () => {
  const fetcher = vi.fn<typeof fetch>().mockImplementation((path) => {
    const url = new URL(
      path instanceof Request ? path.url : path.toString(),
      'https://oneaster.test',
    );
    const page = Number(url.searchParams.get('page'));
    return Promise.resolve(
      Response.json({
        ok: true,
        data: { ...list, page, total: 41, items: [{ ...ticket, title: `Updated page ${page}` }] },
      }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const first = listInitial({ ok: true, data: { ...list, total: 41 } });
  const second = listInitial({ ok: true, data: { ...list, total: 41, page: 2 } }, 'user', {
    page: 2,
    size: 20,
  });
  const view = renderHook(
    () => ({
      first: useSupportList('user', { page: 1, size: 20 }, { initial: first }),
      second: useSupportList('user', { page: 2, size: 20 }, { initial: second }),
    }),
    { wrapper: Provider },
  );
  const inactive = accountQueryKey(
    0,
    supportDetailQueryKey(owner, 'admin', { id: ticketId, page: 3 }),
  );
  const otherTicket = accountQueryKey(
    0,
    supportDetailQueryKey(owner, 'user', { id: '00000000-0000-4000-8000-000000000099', page: 1 }),
  );
  const unrelated = [
    otherTicket,
    accountQueryKey(0, supportListQueryKey({ ...owner, id: '99' }, 'user')),
    accountQueryKey(1, supportListQueryKey(owner, 'user')),
    accountQueryKey(0, ['account', owner.issuer, owner.id, 'billing', 'wallet']),
  ];
  scope().client.setQueryData(inactive, { marker: 'inactive' });
  for (const key of unrelated) scope().client.setQueryData(key, { marker: 'unchanged' });
  await act(async () => {
    await invalidateSupport(scope(), ticketId);
  });
  await waitFor(() =>
    expect(view.result.current.first.data?.items[0].title).toBe('Updated page 1'),
  );
  expect(view.result.current.second.data?.items[0].title).toBe('Updated page 2');
  expect(fetcher).toHaveBeenCalledTimes(2);
  expect(scope().client.getQueryState(inactive)?.isInvalidated).toBe(true);
  for (const key of unrelated) expect(scope().client.getQueryState(key)?.isInvalidated).toBe(false);
});

test('write confirmation cancels an older read without cached data before taking the fresh result', async () => {
  const old = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(old.promise)
    .mockResolvedValueOnce(
      Response.json({
        ok: true,
        data: { ...list, items: [{ ...ticket, title: 'Confirmed new state' }] },
      }),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const view = renderHook(() => useSupportList('user', { page: 1, size: 20 }), {
    wrapper: Provider,
  });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  let invalidated: Promise<void> | undefined;
  act(() => {
    invalidated = invalidateSupport(scope(), ticketId);
  });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => {
    await invalidated;
  });
  await waitFor(() => expect(view.result.current.data?.items[0].title).toBe('Confirmed new state'));
  await act(async () => {
    old.resolve(Response.json({ ok: true, data: list }));
    await old.promise;
  });
  expect(view.result.current.data?.items[0].title).toBe('Confirmed new state');
});

test('support focus refreshes only stale resources at the list and detail lifetimes without any periodic read', async () => {
  let now = 2000000000000;
  vi.spyOn(Date, 'now').mockImplementation(() => now);
  const requests: string[] = [];
  const fetcher = vi.fn<typeof fetch>().mockImplementation((input) => {
    const path = input instanceof Request ? input.url : input.toString();
    requests.push(path);
    return Promise.resolve(
      Response.json({ ok: true, data: path.includes(ticketId) ? conversation : list }),
    );
  });
  vi.stubGlobal('fetch', fetcher);
  const { Provider } = supportHarness();
  const first = listInitial({ ok: true, data: list });
  const second = detailInitial({ ok: true, data: conversation });
  const view = renderHook(
    () => ({
      list: useSupportList('user', { page: 1, size: 20 }, { initial: first }),
      detail: useSupportDetail('user', { id: ticketId, page: 1 }, { initial: second }),
    }),
    { wrapper: Provider },
  );
  now += 1000;
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  expect(fetcher).not.toHaveBeenCalled();
  now += 5000;
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(requests).toHaveLength(1));
  expect(requests[0]).toContain(ticketId);
  await waitFor(() => expect(view.result.current.detail.isFetching).toBe(false));
  now += 11000;
  expect(fetcher).toHaveBeenCalledOnce();
  act(() => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await waitFor(() => expect(requests).toHaveLength(3));
  expect(requests.filter((path) => path.includes(ticketId))).toHaveLength(2);
  expect(requests.filter((path) => !path.includes(ticketId))).toHaveLength(1);
});

test('write invalidation cannot bypass a resource permission denial or restart its automatic reads', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockImplementation(() =>
      Promise.resolve(Response.json({ ok: false, error: { kind: 'forbidden' } }, { status: 403 })),
    );
  vi.stubGlobal('fetch', fetcher);
  const { Provider, scope } = supportHarness();
  const seed = detailInitial({ ok: true, data: conversation });
  const view = renderHook(
    () => useSupportDetail('user', { id: ticketId, page: 1 }, { initial: seed }),
    { wrapper: Provider },
  );
  act(() => {
    void view.result.current.refresh();
  });
  await waitFor(() => expect(view.result.current.error?.kind).toBe('forbidden'));
  await act(async () => {
    await invalidateSupport(scope(), ticketId);
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(view.result.current.data).toBeUndefined();
});
