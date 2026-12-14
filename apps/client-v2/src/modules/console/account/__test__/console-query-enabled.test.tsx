import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { fixture, initial, useValue } from './console-query-fixture';

afterEach(() => vi.unstubAllGlobals());

test.each(['boolean', 'callback'] as const)(
  '%s business enabled blocks automatic and explicit reads until authorized',
  async (mode) => {
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: 'read' }));
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(
      ({ allowed }) =>
        useValue('conversation', { enabled: mode === 'boolean' ? allowed : () => allowed }),
      { wrapper: f.Provider, initialProps: { allowed: false } },
    );
    act(() => void view.result.current.refresh());
    expect(fetcher).not.toHaveBeenCalled();
    view.rerender({ allowed: true });
    await waitFor(() => expect(view.result.current.data).toBe('read'));
    expect(fetcher).toHaveBeenCalledOnce();
    view.rerender({ allowed: false });
    act(() => void view.result.current.refresh());
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('business enabled callbacks evaluate the original query state for explicit refresh', async () => {
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, data: 'allowed' }));
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(
    () =>
      useValue('conversation', {
        initial: initial(),
        enabled: (resource) => resource.state.dataUpdatedAt > 0 && !resource.state.isInvalidated,
      }),
    { wrapper: f.Provider },
  );
  await act(() =>
    f.scope().client.invalidateQueries({ queryKey: f.key(), exact: true, refetchType: 'none' }),
  );
  act(() => void view.result.current.refresh());
  expect(fetcher).not.toHaveBeenCalled();
  expect(view.result.current.data).toBe('private DTO');
});

test('refresh from an old authenticated scope cannot start a read after identity changes', () => {
  const f = fixture();
  const fetcher = vi.fn<typeof fetch>();
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useValue('conversation', { initial: initial(), enabled: false }), {
    wrapper: f.Provider,
  });
  const { refresh } = view.result.current;
  act(() => f.change({ status: 'anonymous', revision: 1 }));
  act(() => void refresh());
  expect(fetcher).not.toHaveBeenCalled();
});
