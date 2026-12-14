import {
  NavigationStateProvider,
  useNavigationState,
  usePrepareNavigation,
} from '../../../../lib/navigation-state';
import { act, renderHook } from '@testing-library/react';
import { useState } from 'react';
import { expect, test, vi } from 'vitest';
import type * as AuthModule from '../../../auth';
import { useAuth, type AuthView } from '../../../auth';
import { ConsoleAccountProvider, useConsoleAccount } from '../index';
vi.mock('../../../auth', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>();
  return { ...original, useAuth: vi.fn() };
});
function createAuthView(): AuthView {
  return {
    isLogin: true,
    status: 'authenticated',
    user: { id: '42', username: 'alice', displayName: 'Alice' },
    error: null,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
    restore: vi.fn().mockResolvedValue({ ok: true, data: null }),
    login: vi.fn().mockResolvedValue({ ok: false, error: { kind: 'network' } }),
    logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
    rememberRegistration: vi.fn(),
  };
}

function usePrivateView() {
  const account = useConsoleAccount();
  const [draft, setDraft] = useState('');
  return { account, draft, setDraft };
}

test.each([
  { status: 'restoring' },
  { status: 'unavailable', error: { kind: 'network' } },
] as const)('the same account preserves private UI across a $status recovery', (snapshot) => {
  const auth = createAuthView();
  if (!auth.user) throw new Error('Expected user');
  const account = auth.user;
  vi.mocked(useAuth).mockReturnValue(auth);
  const view = renderHook(usePrivateView, {
    wrapper: ({ children }) => (
      <ConsoleAccountProvider account={account}>{children}</ConsoleAccountProvider>
    ),
  });
  act(() => view.result.current.setDraft('Private in-progress work'));
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    isLogin: false,
    status: snapshot.status,
    user: null,
    error: snapshot.status === 'unavailable' ? snapshot.error : null,
  });
  view.rerender();
  expect(view.result.current.draft).toBe('Private in-progress work');
  expect(view.result.current.account).toBe(account);
  vi.mocked(useAuth).mockReturnValue(auth);
  view.rerender();
  expect(view.result.current.draft).toBe('Private in-progress work');
});

test.each(['revision', 'owner', 'issuer'] as const)(
  'a changed authenticated %s clears prior account private UI',
  (change) => {
    const auth = createAuthView();
    if (!auth.user) throw new Error('Expected user');
    let account = { ...auth.user, issuer: 'issuer-a' };
    vi.mocked(useAuth).mockReturnValue({ ...auth, user: account });
    const view = renderHook(usePrivateView, {
      wrapper: ({ children }) => (
        <ConsoleAccountProvider account={account}>{children}</ConsoleAccountProvider>
      ),
    });
    act(() => view.result.current.setDraft('Alice only'));
    if (change === 'owner') account = { ...account, id: '99', username: 'bob', displayName: 'Bob' };
    if (change === 'issuer') account = { ...account, issuer: 'issuer-b' };
    vi.mocked(useAuth).mockReturnValue({
      ...auth,
      user: account,
      revision: change === 'revision' ? 1 : 0,
    });
    view.rerender();
    expect(view.result.current.draft).toBe('');
    expect(view.result.current.account).toBe(account);
  },
);

test('fresh account props update the context without discarding the same identity draft', () => {
  const auth = createAuthView();
  if (!auth.user) throw new Error('Expected user');
  let account = auth.user;
  vi.mocked(useAuth).mockReturnValue(auth);
  const view = renderHook(usePrivateView, {
    wrapper: ({ children }) => (
      <ConsoleAccountProvider account={account}>{children}</ConsoleAccountProvider>
    ),
  });
  act(() => view.result.current.setDraft('Keep this draft'));
  account = { ...account, displayName: 'Fresh display name' };
  view.rerender();
  expect(view.result.current.account.displayName).toBe('Fresh display name');
  expect(view.result.current.draft).toBe('Keep this draft');
});

function useNavigableDraft() {
  const [draft, setDraft] = useNavigationState(
    'draft',
    '',
    (value): value is string => typeof value === 'string',
  );
  return { draft, setDraft, prepare: usePrepareNavigation() };
}

test.each(['https://gateway.test/gateway-test', `https://gateway.test/${'a'.repeat(1000)}`])(
  'native issuer %s mounts and restores its language navigation draft',
  (issuer) => {
    const auth = createAuthView();
    if (!auth.user) throw new Error('Expected user');
    const account = { ...auth.user, issuer };
    vi.mocked(useAuth).mockReturnValue(auth);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <NavigationStateProvider>
        <ConsoleAccountProvider account={account}>{children}</ConsoleAccountProvider>
      </NavigationStateProvider>
    );
    const first = renderHook(useNavigableDraft, { wrapper });
    act(() => first.result.current.setDraft('Native private draft'));
    act(() => expect(first.result.current.prepare('/zh/console')).toBe(true));
    first.unmount();
    window.history.replaceState({}, '', '/zh/console');
    const second = renderHook(useNavigableDraft, { wrapper });
    expect(second.result.current.draft).toBe('Native private draft');
    second.unmount();
    sessionStorage.clear();
  },
);

test.each(['https://other.test/gateway-test', 'https://gateway.test/other'])(
  'same user at issuer %s cannot restore another issuer draft',
  (other) => {
    const auth = createAuthView();
    if (!auth.user) throw new Error('Expected user');
    let account = { ...auth.user, issuer: 'https://gateway.test/gateway-test' };
    vi.mocked(useAuth).mockReturnValue(auth);
    const wrapper = ({ children }: { children: React.ReactNode }) => (
      <NavigationStateProvider>
        <ConsoleAccountProvider account={account}>{children}</ConsoleAccountProvider>
      </NavigationStateProvider>
    );
    const first = renderHook(useNavigableDraft, { wrapper });
    act(() => first.result.current.setDraft('Native private draft'));
    act(() => expect(first.result.current.prepare('/zh/console')).toBe(true));
    first.unmount();
    account = { ...account, issuer: other };
    window.history.replaceState({}, '', '/zh/console');
    const second = renderHook(useNavigableDraft, { wrapper });
    expect(second.result.current.draft).toBe('');
    second.unmount();
    sessionStorage.clear();
  },
);
