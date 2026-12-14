import { render, screen, waitFor } from '@testing-library/react';
import { beforeEach, expect, test, vi } from 'vitest';
import type * as AuthModule from '../../../../modules/auth';
import { useAuth, type AuthSnapshot, type AuthView } from '../../../../modules/auth';
import { ConsoleTestProvider } from '../../../../i18n/testing/console-provider';
import { ConsoleAuthBoundary } from '../console-auth-boundary';

const navigation = vi.hoisted(() => ({
  refresh: vi.fn(),
  replace: vi.fn(),
  pathname: '/console/keys',
  search: new URLSearchParams(),
}));
vi.mock('../../../../lib/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
}));
vi.mock('next/navigation', () => ({
  useRouter: () => navigation,
  usePathname: () => navigation.pathname,
  useSearchParams: () => navigation.search,
}));
vi.mock('../../../../modules/auth', async (original) => ({
  ...(await original<typeof AuthModule>()),
  useAuth: vi.fn(),
}));
const session = {
  user: { id: '42', username: 'alice', displayName: 'Alice' },
  accessExpiresAt: 100000,
  sessionExpiresAt: 200000,
};
function createAuthView(snapshot: AuthSnapshot = { status: 'authenticated', session }): AuthView {
  return {
    isLogin: snapshot.status === 'authenticated',
    status: snapshot.status,
    user: snapshot.status === 'authenticated' ? snapshot.session.user : null,
    error: null,
    revision: 0,
    registeredUsername: '',
    sessionOrigin: 'initial',
    restore: vi.fn().mockResolvedValue({ ok: true, data: session }),
    login: vi.fn(),
    logout: vi.fn(),
    rememberRegistration: vi.fn(),
  };
}
beforeEach(() => {
  navigation.refresh.mockReset();
  navigation.replace.mockReset();
});

test('same numeric user id from a different known issuer cannot render the previous issuer resources', () => {
  const issuer = '075dedd0-b99c-47a2-80fd-e4d8cda7211e';
  const auth = createAuthView({
    status: 'authenticated',
    session: { ...session, user: { ...session.user, issuer } },
  });
  vi.mocked(useAuth).mockReturnValue(auth);
  const content = (
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42" ownerIssuer={issuer}>
        <p>Issuer A private wallet</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>
  );
  const view = render(content);
  expect(screen.getByText('Issuer A private wallet')).toBeVisible();
  vi.mocked(useAuth).mockReturnValue({
    ...auth,
    user: { ...session.user, issuer: '075dedd0-b99c-47a2-80fd-e4d8cda7211f' },
  });
  view.rerender(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42" ownerIssuer={issuer}>
        <p>Issuer A private wallet</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByText('Issuer A private wallet')).not.toBeInTheDocument();
  expect(navigation.refresh).toHaveBeenCalledOnce();
});

test('a known server issuer requires restoration before a client session lacking issuer can render private data', async () => {
  const issuer = '075dedd0-b99c-47a2-80fd-e4d8cda7211e';
  const auth = createAuthView();
  vi.mocked(auth.restore).mockResolvedValue({
    ok: true,
    data: { ...session, user: { ...session.user, issuer } },
  });
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <ConsoleTestProvider>
      <ConsoleAuthBoundary ownerId="42" ownerIssuer={issuer}>
        <p>Unverified issuer wallet</p>
      </ConsoleAuthBoundary>
    </ConsoleTestProvider>,
  );
  expect(screen.queryByText('Unverified issuer wallet')).not.toBeInTheDocument();
  await waitFor(() => expect(auth.restore).toHaveBeenCalledExactlyOnceWith(false));
  await waitFor(() => expect(navigation.refresh).toHaveBeenCalledOnce());
});
