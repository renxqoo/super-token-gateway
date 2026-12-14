import { useCallback, useLayoutEffect, type ReactNode } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import {
  AuthProvider,
  AuthAccountQueryProvider,
  useAuth,
  type AuthResult,
  type AuthSession,
  type AuthView,
} from '../../../auth';
import { readQueryResult, useAccountQueryScope } from '../../../../lib/query';
import { ConsoleRecoveryProvider } from '../console-recovery';
import { useConsoleQuery } from '../query';

vi.mock('../../../auth/store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => task(),
}));

beforeEach(() =>
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function channel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  ),
);
afterEach(() => vi.unstubAllGlobals());

function Boundary({ children }: { children: ReactNode }) {
  const { status, restore: retry } = useAuth();
  const recover = useCallback(async () => {
    await retry(false);
  }, [retry]);
  if (status === 'unavailable')
    return <button onClick={() => void retry(false)}>Retry auth</button>;
  if (status !== 'authenticated') return <p>restoring</p>;
  return <ConsoleRecoveryProvider recover={recover}>{children}</ConsoleRecoveryProvider>;
}
test('a same-owner explicit auth retry resumes the rejected account scope after failed recovery unmounted the query', async () => {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function channel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  );
  const session: AuthSession = {
    user: { id: '42', issuer: 'https://core.example', username: 'alice', displayName: 'Alice' },
    accessExpiresAt: Date.now() + 3600000,
    sessionExpiresAt: Date.now() + 86400000,
  };
  const restore = vi
    .fn<() => Promise<AuthResult<AuthSession | null>>>()
    .mockResolvedValueOnce({ ok: false, error: { kind: 'network' } })
    .mockResolvedValue({ ok: true, data: session });
  let auth: AuthView | undefined;
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  const read = vi.fn().mockResolvedValueOnce('initial DTO').mockResolvedValue('fresh DTO');
  function Inspect() {
    const currentAuth = useAuth();
    const currentScope = useAccountQueryScope();
    useLayoutEffect(() => {
      auth = currentAuth;
      scope = currentScope;
    });
    return null;
  }
  function Resource() {
    const query = useConsoleQuery({ queryKey: ['probe'], queryFn: read, staleTime: Infinity });
    return (
      <>
        <button onClick={() => query.reject({ kind: 'unauthenticated' })}>Reject</button>
        <p>{query.data ?? 'pending'}</p>
      </>
    );
  }
  render(
    <AuthProvider
      initialSnapshot={{ status: 'authenticated', session }}
      actions={{ restore, login: vi.fn(), logout: vi.fn() }}
    >
      <AuthAccountQueryProvider>
        <Inspect />
        <Boundary>
          <Resource />
        </Boundary>
      </AuthAccountQueryProvider>
    </AuthProvider>,
  );
  await screen.findByText('initial DTO');
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  await screen.findByRole('button', { name: 'Retry auth' });
  expect(scope?.enabled).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: 'Retry auth' }));
  await waitFor(() => expect(auth?.status).toBe('authenticated'));
  expect(auth?.revision).toBe(0);
  expect(restore).toHaveBeenCalledTimes(2);
  expect(await screen.findByText('fresh DTO')).toBeVisible();
  expect(scope?.enabled).toBe(true);
});

const readPublicAccount = ({ signal }: { signal: AbortSignal }) =>
  readQueryResult('/api/account/public', {
    signal,
    retry: false,
    parse: (data) => String(data),
  });
function PublicResource() {
  const query = useConsoleQuery({
    queryKey: ['public-account'],
    queryFn: readPublicAccount,
    staleTime: Infinity,
  });
  return <p>{query.data ?? 'pending'}</p>;
}
test.each(['unauthenticated', 'session-changed'] as const)(
  'a public account consumer resumes its BFF read after %s without console recovery UI',
  async (kind) => {
    const session: AuthSession = {
      user: { id: '42', issuer: 'https://core.example', username: 'alice', displayName: 'Alice' },
      accessExpiresAt: Date.now() + 3600000,
      sessionExpiresAt: Date.now() + 86400000,
    };
    const restore = vi.fn().mockResolvedValue({ ok: true, data: session });
    const fetcher = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(Response.json({ ok: false, error: { kind } }, { status: 401 }))
      .mockImplementation(() =>
        Promise.resolve(Response.json({ ok: true, data: 'fresh public DTO' })),
      );
    vi.stubGlobal('fetch', fetcher);
    render(
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{ restore, login: vi.fn(), logout: vi.fn() }}
      >
        <AuthAccountQueryProvider>
          <PublicResource />
        </AuthAccountQueryProvider>
      </AuthProvider>,
    );
    await screen.findByText('fresh public DTO');
    expect(restore).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledTimes(2);
  },
);

test.each(['success', 'network'] as const)(
  'joining a pre-rejection silent restore requires fresh proof and stops after a %s retry',
  async (outcome) => {
    const session: AuthSession = {
      user: { id: '42', issuer: 'https://core.example', username: 'alice', displayName: 'Alice' },
      accessExpiresAt: Date.now() + 3600000,
      sessionExpiresAt: Date.now() + 86400000,
    };
    const old = Promise.withResolvers<AuthResult<AuthSession | null>>();
    const fresh = Promise.withResolvers<AuthResult<AuthSession | null>>();
    const restore = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    let scope: ReturnType<typeof useAccountQueryScope> | undefined;
    let auth: AuthView | undefined;
    const read = vi.fn().mockResolvedValue('confirmed DTO');
    function Resource() {
      const current = useAccountQueryScope();
      const currentAuth = useAuth();
      const query = useConsoleQuery({ queryKey: ['joined'], queryFn: read, staleTime: Infinity });
      useLayoutEffect(() => {
        scope = current;
        auth = currentAuth;
      });
      return (
        <>
          <button onClick={() => query.reject({ kind: 'session-changed' })}>Reject</button>
          <p>{query.data ?? 'pending'}</p>
        </>
      );
    }
    render(
      <AuthProvider
        initialSnapshot={{ status: 'authenticated', session }}
        actions={{ restore, login: vi.fn(), logout: vi.fn() }}
      >
        <AuthAccountQueryProvider>
          <Resource />
        </AuthAccountQueryProvider>
      </AuthProvider>,
    );
    await screen.findByText('confirmed DTO');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(restore).toHaveBeenCalledOnce();
    expect(auth?.status).toBe('authenticated');
    const client = scope?.client;
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(scope?.enabled).toBe(false);
    expect(restore).toHaveBeenCalledOnce();
    await act(async () => {
      old.resolve({ ok: true, data: session });
      await old.promise;
    });
    await waitFor(() => expect(restore).toHaveBeenCalledTimes(2));
    expect(scope?.enabled).toBe(false);
    expect(read).toHaveBeenCalledOnce();
    await act(async () => {
      fresh.resolve(
        outcome === 'success'
          ? { ok: true, data: session }
          : { ok: false, error: { kind: 'network' } },
      );
      await fresh.promise;
    });
    if (outcome === 'success') {
      await screen.findByText('confirmed DTO');
      expect(scope?.enabled).toBe(true);
      expect(read).toHaveBeenCalledTimes(2);
    } else {
      expect(scope?.enabled).toBe(false);
      expect(auth?.status).toBe('unavailable');
      expect(read).toHaveBeenCalledOnce();
    }
    expect(scope?.client).toBe(client);
    expect(restore).toHaveBeenCalledTimes(2);
  },
);

test('a console recovery promise cannot bypass the auth proof of a pre-rejection operation', async () => {
  const session: AuthSession = {
    user: { id: '42', issuer: 'https://core.example', username: 'alice', displayName: 'Alice' },
    accessExpiresAt: Date.now() + 3600000,
    sessionExpiresAt: Date.now() + 86400000,
  };
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const restore = vi.fn().mockReturnValue(pending.promise);
  const recover = vi.fn<() => Promise<void>>().mockResolvedValue();
  let scope: ReturnType<typeof useAccountQueryScope> | undefined;
  const read = vi.fn().mockResolvedValue('DTO');
  function Resource() {
    const current = useAccountQueryScope();
    const query = useConsoleQuery({ queryKey: ['override'], queryFn: read, staleTime: Infinity });
    useLayoutEffect(() => {
      scope = current;
    });
    return (
      <>
        <button onClick={() => query.reject({ kind: 'unauthenticated' })}>Reject</button>
        <p>{query.data ?? 'pending'}</p>
      </>
    );
  }
  render(
    <AuthProvider
      initialSnapshot={{ status: 'authenticated', session }}
      actions={{ restore, login: vi.fn(), logout: vi.fn() }}
    >
      <AuthAccountQueryProvider>
        <ConsoleRecoveryProvider recover={recover}>
          <Resource />
        </ConsoleRecoveryProvider>
      </AuthAccountQueryProvider>
    </AuthProvider>,
  );
  await screen.findByText('DTO');
  fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  expect(recover).toHaveBeenCalledOnce();
  expect(scope?.enabled).toBe(false);
  expect(read).toHaveBeenCalledOnce();
  await act(async () => {
    pending.resolve({ ok: true, data: session });
    await pending.promise;
  });
  await screen.findByText('DTO');
  expect(scope?.enabled).toBe(true);
  expect(read).toHaveBeenCalledTimes(2);
});
