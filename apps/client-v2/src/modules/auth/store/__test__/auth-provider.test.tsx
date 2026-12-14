import { act, renderHook } from '@testing-library/react';
import type { ReactNode } from 'react';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import { AuthProvider } from '../../provider';
import { useAuth } from '../../session';
import { session } from './auth-controller-fixture';
import type { AuthResult, AuthSession } from '../../auth-contract';

vi.mock('../request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => task(),
}));

beforeEach(() => {
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function mockChannel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

const actions = {
  restore: () => Promise.resolve({ ok: true as const, data: session }),
  login: () => Promise.resolve({ ok: true as const, data: session }),
  logout: () => Promise.resolve({ ok: true as const, data: null }),
};

function Wrapper({ children }: { children: ReactNode }) {
  return (
    <AuthProvider actions={actions} initialSnapshot={{ status: 'anonymous' }}>
      {children}
    </AuthProvider>
  );
}

test('provider identity is isolated while rerenders retain the current safe session', async () => {
  const first = renderHook(useAuth, { wrapper: Wrapper });
  const second = renderHook(useAuth, { wrapper: Wrapper });
  await act(() => first.result.current.login({ username: 'aster', password: 'password' }));
  first.rerender();
  expect(first.result.current).toMatchObject({
    status: 'authenticated',
    user: session.user,
    error: null,
  });
  expect(second.result.current).toMatchObject({ status: 'anonymous', user: null, error: null });
  expect(first.result.current.isLogin).toBe(true);
  expect(second.result.current.isLogin).toBe(false);
  expect(JSON.stringify(first.result.current)).not.toContain('password');
  await act(() => first.result.current.logout());
  expect(first.result.current).toMatchObject({ status: 'anonymous', user: null, error: null });
  expect(first.result.current.isLogin).toBe(false);
  first.unmount();
  const fresh = renderHook(useAuth, { wrapper: Wrapper });
  expect(fresh.result.current).toMatchObject({ status: 'anonymous', user: null, error: null });
});

test('registration username stays in memory only and clears at an identity boundary', async () => {
  const auth = renderHook(useAuth, { wrapper: Wrapper });
  act(() => auth.result.current.rememberRegistration('new-aster'));
  expect(auth.result.current.registeredUsername).toBe('new-aster');
  await act(() => auth.result.current.login({ username: 'aster', password: 'password' }));
  expect(auth.result.current.registeredUsername).toBe('');
});

test('a missing provider reports the integration error', () => {
  expect(() => renderHook(useAuth)).toThrow('Authentication context is unavailable');
});

test('login and logout update every login-state subscriber in the same provider', async () => {
  const auth = renderHook(() => [useAuth(), useAuth()], { wrapper: Wrapper });
  expect(auth.result.current.map((view) => view.isLogin)).toEqual([false, false]);
  await act(() => auth.result.current[0].login({ username: 'aster', password: 'password' }));
  expect(auth.result.current.map((view) => view.isLogin)).toEqual([true, true]);
  for (const view of auth.result.current) {
    if (!view.isLogin) throw new Error('Expected a signed-in session');
    expect(view.user).toEqual(session.user);
  }
  await act(() => auth.result.current[1].logout());
  expect(auth.result.current.map((view) => view.isLogin)).toEqual([false, false]);
});

test('restoration and failure clear the login flag until a successful retry confirms the session', async () => {
  const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
  const restore = vi.fn().mockReturnValue(pending.promise);
  const auth = renderHook(useAuth, {
    wrapper: ({ children }: { children: ReactNode }) => (
      <AuthProvider
        actions={{ ...actions, restore }}
        initialSnapshot={{ status: 'authenticated', session }}
      >
        {children}
      </AuthProvider>
    ),
  });
  expect(auth.result.current.isLogin).toBe(true);
  let restoration: ReturnType<typeof auth.result.current.restore> | undefined;
  act(() => {
    restoration = auth.result.current.restore(false);
  });
  expect(auth.result.current).toMatchObject({ status: 'restoring', user: null, error: null });
  expect(auth.result.current.isLogin).toBe(false);
  await act(async () => {
    pending.resolve({ ok: false, error: { kind: 'network' } });
    await restoration;
  });
  expect(auth.result.current).toMatchObject({
    status: 'unavailable',
    user: null,
    error: { kind: 'network' },
  });
  expect(auth.result.current.isLogin).toBe(false);
  restore.mockResolvedValue({ ok: true, data: session });
  await act(() => auth.result.current.restore(false));
  expect(auth.result.current).toMatchObject({
    status: 'authenticated',
    user: session.user,
    error: null,
  });
  expect(auth.result.current.isLogin).toBe(true);
  await act(() => auth.result.current.logout());
  expect(auth.result.current).toMatchObject({ status: 'anonymous', user: null, error: null });
  expect(auth.result.current.isLogin).toBe(false);
});

test('the public auth view excludes internal lifecycle methods, snapshots and session deadlines', async () => {
  const auth = renderHook(useAuth, { wrapper: Wrapper });
  await act(() => auth.result.current.login({ username: 'aster', password: 'password' }));
  expect(Object.keys(auth.result.current).toSorted()).toEqual(
    [
      'isLogin',
      'status',
      'user',
      'error',
      'revision',
      'registeredUsername',
      'sessionOrigin',
      'login',
      'logout',
      'restore',
      'rememberRegistration',
    ].toSorted(),
  );
  expect(auth.result.current.user).toEqual(session.user);
  expect(JSON.stringify(auth.result.current)).not.toContain('ExpiresAt');
  const { login, logout, restore, rememberRegistration } = auth.result.current;
  auth.rerender();
  expect(auth.result.current.login).toBe(login);
  expect(auth.result.current.logout).toBe(logout);
  expect(auth.result.current.restore).toBe(restore);
  expect(auth.result.current.rememberRegistration).toBe(rememberRegistration);
});
