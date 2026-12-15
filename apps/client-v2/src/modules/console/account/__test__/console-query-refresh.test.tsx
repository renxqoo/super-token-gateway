import { act, render, renderHook, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { fixture, initial, owner, useValue, Value } from './console-query-fixture';

afterEach(() => vi.unstubAllGlobals());

test.each(['boolean', 'callback'] as const)(
  'an awaited command cannot use an old %s refresh after the business gate closes',
  async (mode) => {
    const f = fixture();
    const command = Promise.withResolvers<void>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: 'read' }));
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(
      ({ allowed }) => {
        const resource = useValue('conversation', {
          initial: seed,
          enabled: mode === 'boolean' ? allowed : () => allowed,
        });
        return async () => {
          await command.promise;
          void resource.refresh();
        };
      },
      { wrapper: f.Provider, initialProps: { allowed: true } },
    );
    const finishing = view.result.current();
    view.rerender({ allowed: false });
    await act(async () => {
      command.resolve();
      await finishing;
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);

test.each([
  ['boolean', false],
  ['boolean', true],
  ['callback', false],
  ['callback', true],
] as const)(
  'an old parameter %s refresh cannot read the current parameter when enabled is %s',
  async (mode, allowed) => {
    const f = fixture();
    const command = Promise.withResolvers<void>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValue(Response.json({ ok: true, data: 'current DTO' }));
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(
      ({ resource, authorized }) => {
        const query = useValue(resource, {
          initial: seed,
          enabled: mode === 'boolean' ? authorized : () => authorized,
        });
        return {
          ...query,
          async finish() {
            await command.promise;
            void query.refresh();
          },
        };
      },
      { wrapper: f.Provider, initialProps: { resource: 'original', authorized: true } },
    );
    const finishing = view.result.current.finish();
    view.rerender({ resource: 'current', authorized: allowed });
    await act(async () => {
      command.resolve();
      await finishing;
    });
    expect(fetcher).not.toHaveBeenCalled();
    expect(view.result.current.data).toBe('private DTO');
    if (allowed) {
      act(() => {
        void view.result.current.refresh();
      });
      await waitFor(() => expect(view.result.current.data).toBe('current DTO'));
      expect(fetcher).toHaveBeenCalledOnce();
      expect(fetcher.mock.calls[0]?.[0]).toBe('/api/console/current');
    }
  },
);

test.each(['boolean', 'callback'] as const)(
  'the current %s business gate still allows manual permission recovery through a saved refresh',
  async (mode) => {
    const f = fixture();
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(
      ({ allowed }) => ({
        first: useValue('conversation', {
          initial: seed,
          enabled: mode === 'boolean' ? allowed : () => allowed,
        }),
        second: useValue('conversation', { initial: seed }),
      }),
      { wrapper: f.Provider, initialProps: { allowed: false } },
    );
    const { refresh } = view.result.current.first;
    view.rerender({ allowed: true });
    act(() => view.result.current.first.reject({ kind: 'forbidden', httpStatus: 403 }));
    await waitFor(() => expect(view.result.current.first.data).toBeUndefined());
    expect(fetcher).not.toHaveBeenCalled();
    let refreshing: ReturnType<typeof refresh>;
    act(() => {
      refreshing = refresh();
    });
    expect(fetcher).toHaveBeenCalledOnce();
    act(() => {
      void view.result.current.second.refresh();
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const result = await act(async () => {
      pending.resolve(Response.json({ ok: true, data: 'authorized DTO' }));
      return await refreshing;
    });
    expect(result).toEqual({ data: 'authorized DTO', error: null });
    await waitFor(() => expect(view.result.current.first.data).toBe('authorized DTO'));
    expect(view.result.current.second.data).toBe('authorized DTO');
  },
);

test('a refresh retained by an unmounted consumer cannot read through a mounted sibling', async () => {
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, data: 'sibling DTO' }));
  vi.stubGlobal('fetch', fetcher);
  const seed = initial();
  const view = render(
    <f.Provider>
      <Value key="first" id="first" options={{ initial: seed }} capture={f.capture('first')} />
      <Value key="second" id="second" options={{ initial: seed }} capture={f.capture('second')} />
    </f.Provider>,
  );
  const { refresh } = f.value();
  view.rerender(
    <f.Provider>
      <Value key="second" id="second" options={{ initial: seed }} capture={f.capture('second')} />
    </f.Provider>,
  );
  act(() => {
    void refresh();
  });
  expect(fetcher).not.toHaveBeenCalled();
  act(() => {
    void f.value('second').refresh();
  });
  await waitFor(() => expect(f.value('second').data).toBe('sibling DTO'));
  expect(fetcher).toHaveBeenCalledOnce();
});

test.each(['owner', 'revision', 'issuer', 'rejected epoch'] as const)(
  'a refresh retained from an old %s cannot read the current authenticated scope',
  async (change) => {
    const f = fixture();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json({ ok: true, data: 'current DTO' })));
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = renderHook(() => useValue('conversation', { initial: seed }), {
      wrapper: f.Provider,
    });
    const { refresh } = view.result.current;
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
    expect(fetcher).toHaveBeenCalledOnce();
    fetcher.mockClear();
    act(() => {
      void refresh();
    });
    expect(fetcher).not.toHaveBeenCalled();
  },
);
