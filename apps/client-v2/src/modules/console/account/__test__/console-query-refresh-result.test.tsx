import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { AuthError } from '../../../auth';
import { fixture, initial, owner, useValue } from './console-query-fixture';

afterEach(() => vi.unstubAllGlobals());

test.each(['boolean', 'callback'] as const)(
  'awaited %s refresh returns the public DTO after ordinary fetching renders',
  async (mode) => {
    const f = fixture();
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(
      ({ count }) => ({
        query: useValue('conversation', {
          initial: seed,
          enabled: mode === 'boolean' ? true : () => count >= 0,
        }),
        count,
      }),
      { wrapper: f.Provider, initialProps: { count: 0 } },
    );
    let refreshing: ReturnType<typeof view.result.current.query.refresh>;
    act(() => {
      refreshing = view.result.current.query.refresh();
    });
    await waitFor(() => expect(view.result.current.query.isFetching).toBe(true));
    view.rerender({ count: 1 });
    const result = await act(async () => {
      pending.resolve(Response.json({ ok: true, data: 'fresh DTO' }));
      return await refreshing;
    });
    expect(result).toEqual({ data: 'fresh DTO', error: null });
    await waitFor(() => expect(view.result.current.query.data).toBe('fresh DTO'));
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test.each<AuthError>([
  { kind: 'network' },
  { kind: 'forbidden', httpStatus: 403, upstreamCode: 'origin_denied' },
  { kind: 'forbidden', httpStatus: 403 },
  { kind: 'business', httpStatus: 404 },
])('awaited refresh reports $kind without exposing a denied DTO as fresh data', async (error) => {
  const f = fixture();
  const fetcher = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: false, error }));
  vi.stubGlobal('fetch', fetcher);
  const seed = initial();
  const view = renderHook(() => useValue('conversation', { initial: seed }), {
    wrapper: f.Provider,
  });
  const result = await act(async () => await view.result.current.refresh());
  expect(result?.error).toMatchObject(error);
  expect(result?.data).toBe(
    error.kind === 'network' || error.upstreamCode === 'origin_denied' ? 'private DTO' : undefined,
  );
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each([
  'closed boolean gate',
  'closed callback gate',
  'reopened gate',
  'new parameter',
  'returned parameter',
  'unmounted consumer',
  'owner',
  'revision',
  'issuer',
  'rejected epoch',
] as const)('an awaiting command cannot consume a refresh result after %s', async (change) => {
  const f = fixture();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: 'current DTO' })));
  vi.stubGlobal('fetch', fetcher);
  const consumed = vi.fn();
  const seed = initial();
  const view = renderHook(
    ({ resource, allowed }) => {
      const query = useValue(resource, {
        initial: seed,
        enabled: change === 'closed callback gate' ? () => allowed : allowed,
      });
      return {
        ...query,
        async finishCommand() {
          const result = await query.refresh();
          if (result && !result.error && result.data) consumed(result.data);
          return result;
        },
      };
    },
    { wrapper: f.Provider, initialProps: { resource: 'original', allowed: true } },
  );
  let finishing: ReturnType<typeof view.result.current.finishCommand> | undefined;
  act(() => {
    finishing = view.result.current.finishCommand();
  });
  expect(fetcher).toHaveBeenCalledOnce();
  if (change.includes('gate')) {
    view.rerender({ resource: 'original', allowed: false });
    if (change === 'reopened gate') view.rerender({ resource: 'original', allowed: true });
  } else if (change.includes('parameter')) {
    view.rerender({ resource: 'current', allowed: true });
    if (change === 'returned parameter') view.rerender({ resource: 'original', allowed: true });
  } else if (change === 'unmounted consumer') view.unmount();
  else {
    act(() => {
      if (change === 'rejected epoch') view.result.current.reject({ kind: 'unauthenticated' });
      else
        f.change({
          status: 'authenticated',
          revision: change === 'revision' ? 1 : 0,
          owner: {
            ...owner,
            id: change === 'owner' ? '99' : owner.id,
            issuer: change === 'issuer' ? 'https://other.example' : owner.issuer,
          },
        });
    });
    await waitFor(() => expect(view.result.current.data).toBe('current DTO'));
  }
  const result = await act(async () => {
    pending.resolve(Response.json({ ok: true, data: 'old command DTO' }));
    return await finishing;
  });
  expect(result).toBeUndefined();
  expect(consumed).not.toHaveBeenCalled();
});
