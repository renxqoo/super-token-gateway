import { useContext } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthProvider } from '../provider';
import { AuthAccountQueryProvider } from '../account-query-provider';
import { AuthContext } from '../store/auth-context';
import { useAuth } from '../session';
import { useAccountQuery, useAccountQueryScope } from '../../../lib/query';
import type { AuthResult, AuthSession } from '../auth-contract';

vi.mock('../store/request-auth-lock', () => ({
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

const session: AuthSession = {
  user: { id: 'A', issuer: 'one', username: 'aster', displayName: 'Aster' },
  accessExpiresAt: Date.now() + 3600000,
  sessionExpiresAt: Date.now() + 86400000,
};

function fixture(restore: () => Promise<AuthResult<AuthSession | null>>) {
  const read = vi.fn().mockResolvedValue('fresh DTO');
  const view = renderHook(
    () => {
      const context = useContext(AuthContext);
      if (!context) throw new Error('Missing auth context');
      return {
        auth: useAuth(),
        controller: context.controller,
        scope: useAccountQueryScope(),
        query: useAccountQuery({
          queryKey: ['private'],
          queryFn: read,
          staleTime: Infinity,
          initialData: { owner: session.user, data: 'SSR DTO', dataUpdatedAt: Date.now() },
        }),
      };
    },
    {
      wrapper: ({ children }) => (
        <AuthProvider
          initialSnapshot={{ status: 'authenticated', session }}
          actions={{
            restore,
            login: () => Promise.resolve({ ok: true, data: session }),
            logout: () => Promise.resolve({ ok: true, data: null }),
          }}
        >
          <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
        </AuthProvider>
      ),
    },
  );
  return { view, read };
}

test('quiet same-account restoration preserves cached DTO, query client and epoch', async () => {
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const { view, read } = fixture(() => pending.promise);
  const { client, epoch } = view.result.current.scope;
  let operation: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    operation = view.result.current.controller.restore(false, true);
  });
  expect(view.result.current.auth.status).toBe('authenticated');
  expect(view.result.current.query.data).toBe('SSR DTO');
  await act(async () => {
    pending.resolve({ ok: true, data: session });
    await operation;
  });
  expect(view.result.current.scope.enabled).toBe(true);
  expect(view.result.current.scope.client).toBe(client);
  expect(view.result.current.scope.epoch).toBe(epoch);
  expect(view.result.current.query.data).toBe('SSR DTO');
  expect(read).not.toHaveBeenCalled();
});

test('a successful anonymous restoration cannot confirm rejected reads or reseed after same-owner login', async () => {
  const { view, read } = fixture(() => Promise.resolve({ ok: true, data: null }));
  act(() => {
    view.result.current.scope.rejectIdentity();
  });
  await act(() => view.result.current.auth.restore(false));
  expect(view.result.current.auth.status).toBe('anonymous');
  expect(view.result.current.scope.enabled).toBe(false);
  expect(view.result.current.query.data).toBeUndefined();
  expect(read).not.toHaveBeenCalled();
  await act(() => view.result.current.auth.login({ username: 'aster', password: 'password' }));
  await waitFor(() => expect(view.result.current.query.data).toBe('fresh DTO'));
  expect(read).toHaveBeenCalledOnce();
});

test('an operation started before rejection cannot confirm it, while a later explicit restore can', async () => {
  const first = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const second = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const restore = vi.fn().mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
  const { view, read } = fixture(restore);
  let old: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    old = view.result.current.controller.restore(false, true);
  });
  act(() => {
    view.result.current.scope.rejectIdentity();
  });
  const { epoch } = view.result.current.scope;
  await act(async () => {
    first.resolve({ ok: true, data: session });
    await old;
  });
  expect(view.result.current.auth.status).toBe('authenticated');
  expect(view.result.current.scope.enabled).toBe(false);
  expect(read).not.toHaveBeenCalled();
  let fresh: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    fresh = view.result.current.auth.restore(false);
  });
  await act(async () => {
    second.resolve({ ok: true, data: session });
    await fresh;
  });
  await waitFor(() => expect(view.result.current.query.data).toBe('fresh DTO'));
  expect(view.result.current.scope.epoch).toBe(epoch);
  expect(read).toHaveBeenCalledOnce();
});

test('a detached auth provider cannot apply a late restoration or confirm its rejected scope', async () => {
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const { view, read } = fixture(() => pending.promise);
  act(() => {
    view.result.current.scope.rejectIdentity();
  });
  let operation: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    operation = view.result.current.auth.restore(false);
  });
  const oldScope = view.result.current.scope;
  const confirm = oldScope.captureRecoveryConfirmation();
  view.unmount();
  await act(async () => {
    pending.resolve({ ok: true, data: session });
    await operation;
  });
  confirm();
  expect(oldScope.capture()()).toBe(false);
  expect(oldScope.client.getQueryCache().getAll()).toHaveLength(0);
  expect(await operation).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect(read).not.toHaveBeenCalled();
});

test('a generation-invalidated restore cannot unlock a new rejection after same-owner login', async () => {
  const old = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const fresh = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const restore = vi.fn().mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
  const { view } = fixture(restore);
  act(() => {
    view.result.current.scope.rejectIdentity();
  });
  let obsolete: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    obsolete = view.result.current.controller.restore(false, true);
  });
  await act(() => view.result.current.auth.login({ username: 'aster', password: 'password' }));
  expect(view.result.current.scope.enabled).toBe(true);
  act(() => {
    view.result.current.scope.rejectIdentity();
  });
  const rejectedEpoch = view.result.current.scope.epoch;
  await act(async () => {
    old.resolve({ ok: true, data: session });
    await obsolete;
  });
  expect(await obsolete).toMatchObject({ ok: false, error: { kind: 'aborted' } });
  expect(view.result.current.scope.enabled).toBe(false);
  expect(view.result.current.scope.epoch).toBe(rejectedEpoch);
  let current: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    current = view.result.current.auth.restore(false);
  });
  await act(async () => {
    fresh.resolve({ ok: true, data: session });
    await current;
  });
  expect(view.result.current.scope.enabled).toBe(true);
  expect(view.result.current.scope.epoch).toBe(rejectedEpoch);
});
