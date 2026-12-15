import { act, renderHook, waitFor } from '@testing-library/react';
import { useQuery } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import { usePublicQueryClient } from '../../../../lib/query';
import { fixture, flush, initial, owner, useValue } from './console-query-fixture';

afterEach(() => vi.unstubAllGlobals());

test.each(['unauthenticated', 'session-changed'] as const)(
  'command %s clears all private resources, cancels reads, and waits for recovery confirmation',
  async (kind) => {
    const f = fixture();
    const recovered = Promise.withResolvers<void>();
    f.recover.mockReturnValue(recovered.promise);
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(pending.promise)
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: true, data: 'confirmed DTO' })),
      );
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(
      () => {
        const first = useValue('conversation', { initial: seed });
        const other = useValue('other');
        const publicClient = usePublicQueryClient();
        const publicQuery = useQuery(
          {
            queryKey: ['public'],
            queryFn: () => Promise.resolve('public network'),
            initialData: 'public DTO',
            staleTime: Infinity,
          },
          publicClient,
        );
        return { first, other, publicQuery, publicClient };
      },
      { wrapper: f.Provider },
    );
    const signal = fetcher.mock.calls[0]?.[1]?.signal;
    const { epoch } = f.scope();
    f.scope().client.setQueryData(f.key('inactive'), { data: 'inactive DTO' });
    act(() => view.result.current.first.reject({ kind }));
    expect(f.recover).toHaveBeenCalledExactlyOnceWith({ kind });
    expect(signal?.aborted).toBe(true);
    expect(f.scope().epoch).toBe(epoch + 1);
    expect(f.scope().enabled).toBe(false);
    expect(view.result.current.first.data).toBeUndefined();
    expect(view.result.current.other.data).toBeUndefined();
    expect(
      f
        .scope()
        .client.getQueryCache()
        .getAll()
        .every((query) => query.state.data === undefined),
    ).toBe(true);
    expect(view.result.current.publicQuery.data).toBe('public DTO');
    expect(view.result.current.publicClient.getQueryData(['public'])).toBe('public DTO');
    act(() => {
      f.change({ status: 'restoring', revision: 0 });
      f.change({ status: 'authenticated', owner, revision: 0 });
      void view.result.current.first.refresh();
    });
    expect(f.scope().enabled).toBe(false);
    expect(fetcher).toHaveBeenCalledOnce();
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: 'late private DTO' }));
      await pending.promise;
    });
    expect(view.result.current.other.data).toBeUndefined();
    await act(async () => {
      recovered.resolve();
      await recovered.promise;
    });
    await waitFor(() => expect(view.result.current.first.data).toBe('confirmed DTO'));
    expect(view.result.current.other.data).toBe('confirmed DTO');
    expect(f.scope().enabled).toBe(true);
    expect(fetcher).toHaveBeenCalledTimes(3);
    expect(view.result.current.publicQuery.data).toBe('public DTO');
  },
);

test('command identity failure still recovers when the original query was removed before rejection', async () => {
  const f = fixture();
  const recovered = Promise.withResolvers<void>();
  f.recover.mockReturnValue(recovered.promise);
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, data: 'recovered DTO' }));
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useValue('conversation', { initial: initial() }), {
    wrapper: f.Provider,
  });
  const { reject } = view.result.current;
  f.scope().client.removeQueries({ queryKey: f.key(), exact: true });
  expect(f.scope().client.getQueryState(f.key())).toBeUndefined();
  act(() => reject({ kind: 'unauthenticated' }));
  expect(f.recover).toHaveBeenCalledExactlyOnceWith({ kind: 'unauthenticated' });
  expect(f.scope().enabled).toBe(false);
  expect(view.result.current.data).toBeUndefined();
  await act(async () => {
    recovered.resolve();
    await recovered.promise;
  });
  await waitFor(() => expect(view.result.current.data).toBe('recovered DTO'));
  expect(fetcher).toHaveBeenCalledOnce();
});

test('failed command identity recovery never confirms the suspended scope', async () => {
  const f = fixture();
  const failure = Promise.withResolvers<void>();
  f.recover.mockReturnValue(failure.promise);
  const view = renderHook(() => useValue('conversation', { initial: initial(), enabled: false }), {
    wrapper: f.Provider,
  });
  act(() => view.result.current.reject({ kind: 'unauthenticated' }));
  await act(async () => {
    failure.reject(new Error('restore failed'));
    await failure.promise.catch(() => {});
  });
  act(() => f.change({ status: 'authenticated', owner, revision: 0 }));
  expect(f.scope().enabled).toBe(false);
  expect(view.result.current.data).toBeUndefined();
});

test('a resolved command recovery cannot unlock a source that is still restoring', async () => {
  const f = fixture();
  f.recover.mockImplementation(() => {
    f.change({ status: 'restoring', revision: 0 });
    return Promise.resolve();
  });
  const view = renderHook(() => useValue('conversation', { initial: initial(), enabled: false }), {
    wrapper: f.Provider,
  });
  act(() => view.result.current.reject({ kind: 'session-changed' }));
  await act(flush);
  expect(f.scope().enabled).toBe(false);
  act(() => f.change({ status: 'authenticated', owner, revision: 0 }));
  expect(f.scope().enabled).toBe(false);
  expect(view.result.current.data).toBeUndefined();
});

test('an old command recovery confirmation cannot unlock a later rejected epoch', async () => {
  const f = fixture();
  const first = Promise.withResolvers<void>();
  const second = Promise.withResolvers<void>();
  f.recover.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const view = renderHook(() => useValue('conversation', { initial: initial(), enabled: false }), {
    wrapper: f.Provider,
  });
  act(() => view.result.current.reject({ kind: 'unauthenticated' }));
  act(() => f.change({ status: 'authenticated', owner: { ...owner, id: '99' }, revision: 1 }));
  expect(f.scope().enabled).toBe(true);
  act(() => view.result.current.reject({ kind: 'session-changed' }));
  const rejectedEpoch = f.scope().epoch;
  await act(async () => {
    first.resolve();
    await first.promise;
  });
  expect(f.scope().enabled).toBe(false);
  expect(f.scope().epoch).toBe(rejectedEpoch);
  await act(async () => {
    second.resolve();
    await second.promise;
  });
  expect(f.scope().enabled).toBe(true);
  expect(f.scope().epoch).toBe(rejectedEpoch);
  expect(f.recover).toHaveBeenCalledTimes(2);
});
