import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { onlineManager } from '@tanstack/react-query';
import { afterEach, expect, test, vi } from 'vitest';
import type { AuthError } from '../../../auth';
import { fixture, flush, initial, useValue, Value } from './console-query-fixture';

afterEach(() => {
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

test.each<AuthError>([
  { kind: 'forbidden', httpStatus: 403, message: 'command secret' },
  { kind: 'business', httpStatus: 404 },
])(
  'command $kind rejection revokes both consumers immediately and cancels only its original read',
  async (rejection) => {
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
    const f = fixture();
    const pending = Promise.withResolvers<Response>();
    const otherPending = Promise.withResolvers<Response>();
    const fetcher = vi
      .fn<typeof fetch>()
      .mockReturnValueOnce(pending.promise)
      .mockReturnValue(otherPending.promise);
    vi.stubGlobal('fetch', fetcher);
    const seed = initial();
    const view = render(
      <f.Provider>
        <Value key="first" id="first" options={{ initial: seed }} capture={f.capture('first')} />
        <Value key="second" id="second" options={{ initial: seed }} />
        <Value
          key="other"
          id="other"
          resource="other"
          options={{
            initial: initial('other DTO'),
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
          }}
          capture={f.capture('other')}
        />
      </f.Provider>,
    );
    const inactive = f.key('inactive');
    f.scope().client.setQueryData(inactive, { data: 'inactive DTO' });
    act(() => {
      void f.value().refresh();
    });
    act(() => {
      void f.value('other').refresh();
    });
    const signal = fetcher.mock.calls[0]?.[1]?.signal;
    const otherSignal = fetcher.mock.calls[1]?.[1]?.signal;
    act(() => f.value().reject(rejection));
    expect(signal?.aborted).toBe(true);
    expect(otherSignal?.aborted).toBe(false);
    expect(f.scope().client.getQueryState(f.key())).toMatchObject({
      data: { denied: true },
      error: { kind: rejection.kind, denied: true, automatic: false },
      fetchStatus: 'idle',
      status: 'error',
    });
    expect(screen.getByTestId('other')).toHaveTextContent('other DTO');
    expect(f.scope().client.getQueryData(inactive)).toEqual({ data: 'inactive DTO' });
    expect(f.scope().enabled).toBe(true);
    expect(f.recover).not.toHaveBeenCalled();
    await waitFor(() => expect(screen.getByTestId('first')).not.toHaveTextContent('private DTO'));
    expect(screen.getByTestId('second')).not.toHaveTextContent('private DTO');
    expect(f.scope().client.getQueryState(f.key())?.error?.message).not.toContain('command secret');
    view.rerender(
      <f.Provider>
        <Value key="first" id="first" options={{ initial: seed }} capture={f.capture('first')} />
        <Value key="second" id="second" options={{ initial: seed }} />
        <Value key="new" id="new" options={{ initial: initial('fresh SSR DTO') }} />
        <Value
          key="other"
          id="other"
          resource="other"
          options={{
            initial: initial('other DTO'),
            refetchOnWindowFocus: false,
            refetchOnReconnect: false,
          }}
          capture={f.capture('other')}
        />
      </f.Provider>,
    );
    expect(screen.getByTestId('new')).not.toHaveTextContent('fresh SSR DTO');
    act(() => {
      fireEvent(window, new Event('focus'));
      onlineManager.setOnline(false);
      onlineManager.setOnline(true);
    });
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: 'late DTO' }));
      otherPending.resolve(Response.json({ ok: true, data: 'other refreshed DTO' }));
      await Promise.all([pending.promise, otherPending.promise]);
    });
    await waitFor(() =>
      expect(screen.getByTestId('other')).toHaveTextContent('other refreshed DTO'),
    );
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(f.scope().client.getQueryData(f.key())).toEqual({ denied: true });
  },
);

test('command denial survives a pending manual read and temporary failure until a real manual success', async () => {
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  const f = fixture();
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue(Response.json({ ok: true, data: 'authorized DTO' }));
  vi.stubGlobal('fetch', fetcher);
  const seed = initial();
  const view = render(
    <f.Provider>
      <Value id="first" options={{ initial: seed }} capture={f.capture('first')} />
      <Value id="second" options={{ initial: seed }} />
    </f.Provider>,
  );
  act(() => f.value().reject({ kind: 'forbidden' }));
  await waitFor(() => expect(screen.getByTestId('first')).toHaveTextContent('forbidden'));
  act(() => {
    void f.value().refresh();
  });
  view.rerender(
    <f.Provider>
      <Value id="first" options={{ initial: seed }} capture={f.capture('first')} />
      <Value id="second" options={{ initial: seed }} />
      <Value id="new" options={{ initial: initial('server DTO') }} />
    </f.Provider>,
  );
  fireEvent(window, new Event('focus'));
  act(() => {
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(f.scope().client.getQueryData(f.key())).toEqual({ denied: true });
  await act(async () => {
    pending.resolve(Response.json({ ok: false, error: { kind: 'network' } }));
    await pending.promise;
  });
  await waitFor(() => expect(screen.getByTestId('first')).toHaveTextContent('network'));
  act(() => {
    fireEvent(window, new Event('focus'));
    onlineManager.setOnline(false);
    onlineManager.setOnline(true);
  });
  await act(flush);
  expect(fetcher).toHaveBeenCalledOnce();
  expect(screen.getByTestId('new')).not.toHaveTextContent('server DTO');
  act(() => {
    void f.value().refresh();
  });
  await waitFor(() => expect(screen.getByTestId('first')).toHaveTextContent('authorized DTO'));
  expect(screen.getByTestId('second')).toHaveTextContent('authorized DTO');
  expect(screen.getByTestId('new')).toHaveTextContent('authorized DTO');
  expect(fetcher).toHaveBeenCalledTimes(2);
  fireEvent(window, new Event('focus'));
  await waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
});

test.each<AuthError>([
  { kind: 'network' },
  { kind: 'business', httpStatus: 409, message: 'command failed' },
  { kind: 'forbidden', httpStatus: 403, upstreamCode: 'origin_denied' },
])(
  'ordinary command $kind rejection leaves authorized read data, error, and intent unchanged',
  (error) => {
    const f = fixture();
    const fetcher = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(() => useValue('conversation', { initial: initial() }), {
      wrapper: f.Provider,
    });
    const state = f.scope().client.getQueryState(f.key());
    act(() => view.result.current.reject(error));
    expect(f.scope().client.getQueryState(f.key())).toBe(state);
    expect(view.result.current.data).toBe('private DTO');
    expect(view.result.current.error).toBeNull();
    expect(fetcher).not.toHaveBeenCalled();
    expect(f.recover).not.toHaveBeenCalled();
    expect(f.scope().enabled).toBe(true);
  },
);

test('late command rejection captures the original parameter key and leaves the current resource authorized', async () => {
  const f = fixture();
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValue(Response.json({ ok: true, data: 'current DTO' }));
  vi.stubGlobal('fetch', fetcher);
  const seed = initial();
  const view = renderHook(({ resource }) => useValue(resource, { initial: seed }), {
    wrapper: f.Provider,
    initialProps: { resource: 'original' },
  });
  const { reject } = view.result.current;
  view.rerender({ resource: 'current' });
  act(() => reject({ kind: 'forbidden' }));
  expect(f.scope().client.getQueryData(f.key('original'))).toEqual({ denied: true });
  expect(view.result.current.data).toBe('private DTO');
  expect(f.scope().client.getQueryData(f.key('current'))).toEqual({ data: 'private DTO' });
  act(() => void view.result.current.refresh());
  await waitFor(() => expect(view.result.current.data).toBe('current DTO'));
  expect(fetcher.mock.calls[0]?.[0]).toBe('/api/console/current');
});

test.each(['owner', 'revision', 'issuer'] as const)(
  'late command rejection from an old %s cannot clear new private data',
  (change) => {
    const f = fixture();
    const view = renderHook(
      () => useValue('conversation', { initial: initial(), enabled: false }),
      { wrapper: f.Provider },
    );
    const { reject } = view.result.current;
    const previous = f.scope();
    act(() =>
      f.change({
        status: 'authenticated',
        revision: change === 'revision' ? 1 : 0,
        owner: {
          id: change === 'owner' ? '99' : '42',
          issuer: change === 'issuer' ? 'https://other.example' : 'https://core.example',
        },
      }),
    );
    act(() => {
      f.scope().client.setQueryData(f.key(), { data: 'new owner DTO' });
    });
    act(() => {
      reject({ kind: 'forbidden' });
      reject({ kind: 'unauthenticated' });
    });
    expect(f.scope().client.getQueryData(f.key())).toEqual({ data: 'new owner DTO' });
    expect(f.scope().epoch).toBe(previous.epoch + 1);
    expect(f.scope().enabled).toBe(true);
    expect(f.recover).not.toHaveBeenCalled();
  },
);
