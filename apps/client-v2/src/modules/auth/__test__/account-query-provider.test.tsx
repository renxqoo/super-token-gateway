import { act, render, renderHook, screen, waitFor } from '@testing-library/react';
import { type ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthProvider } from '../provider';
import { AuthAccountQueryProvider } from '../account-query-provider';
import { useAuth } from '../session';
import { QueryReadError, useAccountQuery, useAccountQueryScope } from '../../../lib/query';
import type { AuthSession, AuthResult } from '../auth-contract';
import { AuthErrorMessage } from '..';
import { AuthTestProvider } from './auth-test-provider';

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

test('query failures without business feedback retain the localized fallback instead of exposing the internal kind', () => {
  render(
    <AuthTestProvider>
      <AuthErrorMessage error={new QueryReadError({ kind: 'business' })} />
    </AuthTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    'The request could not be completed. Please try again.',
  );
});

test('explicit business feedback equal to its kind remains legitimate user-visible text', () => {
  render(
    <AuthTestProvider>
      <AuthErrorMessage error={new QueryReadError({ kind: 'business', message: 'business' })} />
    </AuthTestProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(/^business$/);
});

test('the auth query bridge requires its explicit authentication provider', () => {
  expect(() => renderHook(() => null, { wrapper: AuthAccountQueryProvider })).toThrow(
    'Authentication context is unavailable',
  );
});

test('the actual auth bridge hides during restore, preserves renewal, and advances the epoch after same-owner login', async () => {
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const actions = {
    restore: vi.fn().mockReturnValue(pending.promise),
    login: vi.fn().mockResolvedValue({ ok: true, data: session }),
    logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
  };
  const read = vi.fn().mockResolvedValueOnce('first session').mockResolvedValue('second session');
  const wrapper = ({ children }: { children: ReactNode }) => (
    <AuthProvider actions={actions} initialSnapshot={{ status: 'authenticated', session }}>
      <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
    </AuthProvider>
  );
  const view = renderHook(
    () => ({
      auth: useAuth(),
      scope: useAccountQueryScope(),
      query: useAccountQuery({ queryKey: ['value'], queryFn: read, staleTime: Infinity }),
    }),
    { wrapper },
  );
  await waitFor(() => expect(view.result.current.query.data).toBe('first session'));
  const { client } = view.result.current.scope;
  let restored: ReturnType<typeof view.result.current.auth.restore> | undefined;
  act(() => {
    restored = view.result.current.auth.restore(false);
  });
  expect(view.result.current.query.data).toBeUndefined();
  await act(async () => {
    pending.resolve({
      ok: true,
      data: { ...session, accessExpiresAt: session.accessExpiresAt + 1000 },
    });
    await restored;
  });
  expect(view.result.current.scope.client).toBe(client);
  expect(view.result.current.query.data).toBe('first session');
  const oldCallback = view.result.current.scope.capture();
  await act(() => view.result.current.auth.logout());
  expect(view.result.current.query.data).toBeUndefined();
  await act(() => view.result.current.auth.login({ username: 'aster', password: 'password' }));
  await waitFor(() => expect(view.result.current.query.data).toBe('second session'));
  expect(view.result.current.scope.client).toBe(client);
  expect(view.result.current.scope.epoch).toBeGreaterThan(0);
  expect(oldCallback()).toBe(false);
  expect(read).toHaveBeenCalledTimes(2);
});

test('the actual auth identity issuer change replaces the account cache even when its revision does not change', async () => {
  const next = { ...session, user: { ...session.user, issuer: undefined } };
  const actions = {
    restore: () => Promise.resolve({ ok: true as const, data: next }),
    login: () => Promise.resolve({ ok: true as const, data: next }),
    logout: () => Promise.resolve({ ok: true as const, data: null }),
  };
  const read = vi.fn().mockResolvedValue('fresh');
  const view = renderHook(
    () => ({
      auth: useAuth(),
      scope: useAccountQueryScope(),
      query: useAccountQuery({ queryKey: ['value'], queryFn: read, staleTime: Infinity }),
    }),
    {
      wrapper: ({ children }) => (
        <AuthProvider actions={actions} initialSnapshot={{ status: 'authenticated', session }}>
          <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
        </AuthProvider>
      ),
    },
  );
  await waitFor(() => expect(view.result.current.query.data).toBe('fresh'));
  const { epoch } = view.result.current.scope;
  await act(() => view.result.current.auth.restore(false));
  await waitFor(() => expect(view.result.current.query.data).toBe('fresh'));
  expect(view.result.current.scope.epoch).toBeGreaterThan(epoch);
  expect(read).toHaveBeenCalledTimes(2);
});

test('explicit login during initial restoration cannot bootstrap a delayed same-owner SSR payload', async () => {
  const restored = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const network = Promise.withResolvers<string>();
  const actions = {
    restore: () => restored.promise,
    login: () => Promise.resolve({ ok: true as const, data: session }),
    logout: () => Promise.resolve({ ok: true as const, data: null }),
  };
  const view = renderHook(
    () => ({
      auth: useAuth(),
      query: useAccountQuery({
        queryKey: ['value'],
        queryFn: () => network.promise,
        staleTime: Infinity,
        initialData: { owner: session.user, data: 'old SSR', dataUpdatedAt: Date.now() },
      }),
    }),
    {
      wrapper: ({ children }) => (
        <AuthProvider actions={actions} initialSnapshot={{ status: 'restoring' }}>
          <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
        </AuthProvider>
      ),
    },
  );
  await act(() => view.result.current.auth.login({ username: 'aster', password: 'password' }));
  expect(view.result.current.auth.sessionOrigin).toBe('login');
  expect(view.result.current.query.data).toBeUndefined();
  network.resolve('new session');
  restored.resolve({ ok: true, data: session });
  await waitFor(() => expect(view.result.current.query.data).toBe('new session'));
});

test('normal initial restore seeds the already mounted owner-bound SSR query without a duplicate HTTP read', async () => {
  const restored = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const read = vi.fn().mockResolvedValue('HTTP');
  const payload = { owner: session.user, data: 'SSR', dataUpdatedAt: Date.now() - 1000 };
  const actions = {
    restore: () => restored.promise,
    login: () => Promise.resolve({ ok: true as const, data: session }),
    logout: () => Promise.resolve({ ok: true as const, data: null }),
  };
  const view = renderHook(
    () =>
      useAccountQuery({
        queryKey: ['account', 'one', 'A', 'wallet'],
        queryFn: read,
        staleTime: 15000,
        initialData: payload,
      }),
    {
      wrapper: ({ children }) => (
        <AuthProvider actions={actions} initialSnapshot={{ status: 'restoring' }}>
          <AuthAccountQueryProvider>{children}</AuthAccountQueryProvider>
        </AuthProvider>
      ),
    },
  );
  expect(view.result.current.data).toBeUndefined();
  restored.resolve({ ok: true, data: session });
  await waitFor(() => expect(view.result.current.data).toBe('SSR'));
  expect(view.result.current.dataUpdatedAt).toBe(payload.dataUpdatedAt);
  expect(read).not.toHaveBeenCalled();
});
