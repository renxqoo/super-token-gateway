import { useLayoutEffect, useRef } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { fixture, initial, useValue } from './console-query-fixture';

afterEach(() => vi.unstubAllGlobals());

test('refresh in the committed parameter layout reads the current resource instead of the previous one', async () => {
  const f = fixture();
  const fetcher = vi.fn<typeof fetch>().mockImplementation((url) =>
    Promise.resolve(
      Response.json({
        ok: true,
        data: url instanceof Request ? url.url : String(url),
      }),
    ),
  );
  vi.stubGlobal('fetch', fetcher);
  const seed = initial();
  const view = renderHook(
    ({ resource }) => {
      const query = useValue(resource, { initial: seed });
      const requested = useRef(false);
      useLayoutEffect(() => {
        if (resource === 'current' && !requested.current) {
          requested.current = true;
          void query.refresh();
        }
      });
      return query;
    },
    { wrapper: f.Provider, initialProps: { resource: 'previous' } },
  );
  view.rerender({ resource: 'current' });
  await waitFor(() => expect(fetcher).toHaveBeenCalledOnce());
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/console/current');
  await waitFor(() => expect(view.result.current.data).toBe('/api/console/current'));
});

test.each(['boolean', 'callback'] as const)(
  'layout refresh with a %s gate never reads the disabled previous resource or returns the current seed as fresh data',
  async (mode) => {
    const f = fixture();
    const fetcher = vi.fn<typeof fetch>().mockImplementation((url) =>
      Promise.resolve(
        Response.json({
          ok: true,
          data: url instanceof Request ? url.url : String(url),
        }),
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    let refreshing: ReturnType<ReturnType<typeof useValue>['refresh']>;
    const view = renderHook(
      ({ resource }) => {
        const allowed = resource === 'current';
        const query = useValue(resource, {
          initial: initial(`seed-${resource}`),
          enabled:
            mode === 'boolean'
              ? allowed
              : (entry) =>
                  allowed && entry.queryKey.at(-1) === resource && !entry.state.isInvalidated,
        });
        const requested = useRef(false);
        useLayoutEffect(() => {
          if (resource === 'current' && !requested.current) {
            requested.current = true;
            refreshing = query.refresh();
          }
        });
        return query;
      },
      { wrapper: f.Provider, initialProps: { resource: 'previous' } },
    );
    view.rerender({ resource: 'current' });
    const result = await act(async () => await refreshing);
    expect({ requests: fetcher.mock.calls.map(([url]) => url), result }).toEqual({
      requests: ['/api/console/current'],
      result: { data: '/api/console/current', error: null },
    });
  },
);

test.each([false, true])(
  'a cancelled refresh resolves its original Query state without leaking cancellation; cached=%s',
  async (cached) => {
    const f = fixture();
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(
      () => useValue('conversation', { initial: cached ? initial() : undefined }),
      { wrapper: f.Provider },
    );
    let refreshing: ReturnType<typeof view.result.current.refresh>;
    act(() => {
      refreshing = view.result.current.refresh();
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const result = await act(async () => {
      await f.scope().client.cancelQueries({ queryKey: f.key(), exact: true });
      return await refreshing;
    });
    expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
    expect(result).toEqual({ data: cached ? 'private DTO' : undefined, error: null });
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: 'late cancelled DTO' }));
      await pending.promise;
    });
    expect(view.result.current.data).toBe(cached ? 'private DTO' : undefined);
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('an awaited refresh reports a command denial that cancelled its read without returning revoked data', async () => {
  const f = fixture();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useValue('conversation', { initial: initial() }), {
    wrapper: f.Provider,
  });
  let refreshing: ReturnType<typeof view.result.current.refresh>;
  act(() => {
    refreshing = view.result.current.refresh();
    view.result.current.reject({ kind: 'forbidden', httpStatus: 403 });
  });
  const result = await act(async () => await refreshing);
  expect(result?.data).toBeUndefined();
  expect(result?.error).toMatchObject({ kind: 'forbidden', httpStatus: 403 });
  expect(fetcher.mock.calls[0]?.[1]?.signal?.aborted).toBe(true);
  expect(fetcher).toHaveBeenCalledOnce();
});
