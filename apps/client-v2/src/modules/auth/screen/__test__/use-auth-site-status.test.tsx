import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import { useEffect, type ReactNode } from 'react';
import {
  PublicQueryProvider,
  usePublicQueryClient,
  useAccountQueryScope,
} from '../../../../lib/query';
import { AuthProvider, AuthAccountQueryProvider } from '../..';
import { useAuthSiteStatus } from '../use-auth-site-status';
import type { AuthResult, AuthSiteStatus } from '../../auth-contract';
import { siteStatus } from './auth-screen-test-fixture';

const failed: AuthResult<AuthSiteStatus> = { ok: false, error: { kind: 'network' } };
function Wrapper({ children }: { children: ReactNode }) {
  return <PublicQueryProvider>{children}</PublicQueryProvider>;
}
afterEach(() => vi.unstubAllGlobals());

test('SSR success never reads again on mount, focus, reconnect or ordinary rerender', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useAuthSiteStatus({ ok: true, data: siteStatus }, 10), {
    wrapper: Wrapper,
  });
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  view.rerender();
  expect(view.result.current.status).toEqual({ ok: true, data: siteStatus });
  expect(fetcher).not.toHaveBeenCalled();
});

test('new SSR configuration cannot be masked by the old public cache', () => {
  const fetcher = vi.fn();
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(({ data, at }) => useAuthSiteStatus({ ok: true, data }, at), {
    wrapper: Wrapper,
    initialProps: { data: siteStatus, at: 10 },
  });
  view.rerender({ data: { ...siteStatus, registerEnabled: false }, at: 20 });
  expect(view.result.current.status).toEqual({
    ok: true,
    data: { ...siteStatus, registerEnabled: false },
  });
  expect(fetcher).not.toHaveBeenCalled();
});

test('initial failure does not auto-read and same-key manual retries share one public request', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(
    () => ({
      a: useAuthSiteStatus(failed, 10),
      b: useAuthSiteStatus(failed, 10),
      client: usePublicQueryClient(),
    }),
    { wrapper: Wrapper },
  );
  act(() => {
    window.dispatchEvent(new Event('focus'));
    window.dispatchEvent(new Event('online'));
  });
  expect(fetcher).not.toHaveBeenCalled();
  let a!: Promise<AuthResult<AuthSiteStatus>>;
  let b!: Promise<AuthResult<AuthSiteStatus>>;
  act(() => {
    a = view.result.current.a.retry();
    b = view.result.current.b.retry();
  });
  expect(fetcher).toHaveBeenCalledOnce();
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: siteStatus }));
    expect(await a).toEqual({ ok: true, data: siteStatus });
    expect(await b).toEqual({ ok: true, data: siteStatus });
  });
  await waitFor(() => expect(view.result.current.a.status.ok).toBe(true));
  expect(view.result.current.client.getQueryCache().getAll()).toHaveLength(1);
});

test.each([
  { ok: true, data: { ...siteStatus, turnstile: { siteKey: 'public', secretKey: 'private' } } },
  { ok: true, data: { ...siteStatus, passwordLoginEnabled: 'true' } },
  { ok: false, error: { kind: 'configuration', message: 'private' } },
  { ok: false, error: { kind: 'forbidden' } },
  { ok: false, error: { kind: 'business', message: 'private' } },
  { ok: 'yes', data: siteStatus },
])(
  'bad or terminal BFF result cannot populate public cache or automatically retry: %j',
  async (body) => {
    const fetcher = vi
      .fn<typeof fetch>()
      .mockImplementation(() => Promise.resolve(Response.json(body)));
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(
      () => ({ status: useAuthSiteStatus(failed, 10), client: usePublicQueryClient() }),
      { wrapper: Wrapper },
    );
    await act(async () => {
      expect((await view.result.current.status.retry()).ok).toBe(false);
    });
    expect(fetcher).toHaveBeenCalledOnce();
    const state = view.result.current.client.getQueryState(['public', 'auth', 'site-status', 10]);
    expect(state?.data).toBeUndefined();
    expect(state?.error?.message).not.toContain('private');
    expect(JSON.stringify(state?.error)).not.toContain('private');
  },
);

test('one transient failure receives at most one extra attempt inside the read budget', async () => {
  const fetcher = vi.fn<typeof fetch>().mockRejectedValue(new Error('private'));
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useAuthSiteStatus(failed, 10), { wrapper: Wrapper });
  let result!: AuthResult<AuthSiteStatus>;
  await act(async () => {
    result = await view.result.current.retry();
  });
  expect(result).toMatchObject({ ok: false, error: { kind: 'network' } });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('read total budget aborts a stalled fetch at fifteen seconds and clears timers', async () => {
  vi.useFakeTimers();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(new Promise(() => {}));
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useAuthSiteStatus(failed, 10), { wrapper: Wrapper });
  let result!: Promise<AuthResult<AuthSiteStatus>>;
  act(() => {
    result = view.result.current.retry();
  });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(15000);
  });
  expect(await result).toMatchObject({ ok: false, error: { kind: 'timeout' } });
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  view.unmount();
});

test('unmount aborts an in-flight public request and ignores a late successful response', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useAuthSiteStatus(failed, 10), { wrapper: Wrapper });
  let result!: Promise<AuthResult<AuthSiteStatus>>;
  act(() => {
    result = view.result.current.retry();
  });
  view.unmount();
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(true);
  pending.resolve(Response.json({ ok: true, data: siteStatus }));
  expect(await result).toEqual({ ok: false, error: { kind: 'aborted' } });
});

test.each([undefined, 15, 20])(
  'rate limiting with Retry-After %s cannot exceed the total budget or invent a retry delay',
  async (seconds) => {
    const fetcher = vi.fn<typeof fetch>().mockImplementation(() =>
      Promise.resolve(
        Response.json(
          {
            ok: false,
            error: {
              kind: 'rate-limited',
              ...(seconds === undefined ? {} : { retryAfterSeconds: seconds }),
            },
          },
          { status: 429 },
        ),
      ),
    );
    vi.stubGlobal('fetch', fetcher);
    const view = renderHook(() => useAuthSiteStatus(failed, 10), { wrapper: Wrapper });
    await act(async () => {
      expect(await view.result.current.retry()).toMatchObject({
        ok: false,
        error: { kind: 'rate-limited' },
      });
    });
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

test('valid Retry-After allows just one additional read without a nested retry owner', async () => {
  const fetcher = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      Response.json(
        { ok: false, error: { kind: 'rate-limited', retryAfterSeconds: 0 } },
        { status: 429 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ ok: true, data: siteStatus }));
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(() => useAuthSiteStatus(failed, 10), { wrapper: Wrapper });
  await act(async () => {
    expect(await view.result.current.retry()).toEqual({ ok: true, data: siteStatus });
  });
  expect(fetcher).toHaveBeenCalledTimes(2);
});

test('cancelling one observer cannot abort another active consumer of the same public configuration', async () => {
  const pending = Promise.withResolvers<Response>();
  const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
  vi.stubGlobal('fetch', fetcher);
  const view = renderHook(
    () => ({ a: useAuthSiteStatus(failed, 10), b: useAuthSiteStatus(failed, 10) }),
    { wrapper: Wrapper },
  );
  let result!: Promise<AuthResult<AuthSiteStatus>>;
  act(() => {
    result = view.result.current.b.retry();
    view.result.current.a.cancel();
  });
  expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
  await act(async () => {
    pending.resolve(Response.json({ ok: true, data: siteStatus }));
    expect(await result).toEqual({ ok: true, data: siteStatus });
  });
});

test('the enclosing anonymous account provider cannot capture the public configuration cache', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  vi.stubGlobal(
    'fetch',
    vi.fn<typeof fetch>().mockResolvedValue(Response.json({ ok: true, data: siteStatus })),
  );
  const actions = { login: vi.fn(), logout: vi.fn(), restore: vi.fn() };
  function AuthWrapper({ children }: { children: ReactNode }) {
    return (
      <AuthProvider initialSnapshot={{ status: 'anonymous' }} actions={actions}>
        <PublicQueryProvider>
          <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
        </PublicQueryProvider>
      </AuthProvider>
    );
  }
  const view = renderHook(
    () => ({
      query: useAuthSiteStatus(failed, 10),
      publicClient: usePublicQueryClient(),
      account: useAccountQueryScope(),
    }),
    { wrapper: AuthWrapper },
  );
  await act(async () => {
    expect(await view.result.current.query.retry()).toEqual({ ok: true, data: siteStatus });
  });
  expect(
    view.result.current.publicClient.getQueryData(['public', 'auth', 'site-status', 10]),
  ).toEqual(siteStatus);
  expect(view.result.current.account.client.getQueryCache().getAll()).toHaveLength(0);
  expect(actions.restore).not.toHaveBeenCalled();
});

test.each(['unmount', 'snapshot'] as const)(
  'another consumer survives %s cleanup without losing its shared in-flight configuration',
  async (change) => {
    const pending = Promise.withResolvers<Response>();
    const fetcher = vi.fn<typeof fetch>().mockReturnValue(pending.promise);
    vi.stubGlobal('fetch', fetcher);
    const view = render(<App showFirst firstAt={10} />);
    fireEvent.click(screen.getByRole('button', { name: 'second:failed' }));
    view.rerender(
      <App showFirst={change !== 'unmount'} firstAt={change === 'snapshot' ? 20 : 10} />,
    );
    expect(fetcher.mock.calls[0][1]?.signal?.aborted).toBe(false);
    await act(async () => {
      pending.resolve(Response.json({ ok: true, data: siteStatus }));
      await pending.promise;
    });
    expect(await screen.findByRole('button', { name: 'second:ready' })).toBeEnabled();
    expect(fetcher).toHaveBeenCalledOnce();
  },
);

function Consumer({ id, at }: { id: string; at: number }) {
  const { cancel, retry, status } = useAuthSiteStatus(failed, at);
  useEffect(() => () => cancel(), [cancel]);
  return (
    <button onClick={() => void retry()}>
      {id}:{status.ok ? 'ready' : 'failed'}
    </button>
  );
}
function App({ showFirst, firstAt }: { showFirst: boolean; firstAt: number }) {
  return (
    <PublicQueryProvider>
      {showFirst && <Consumer id="first" at={firstAt} />}
      <Consumer id="second" at={10} />
    </PublicQueryProvider>
  );
}
