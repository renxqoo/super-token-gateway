import { Toaster } from '../../../../components/ui/toast';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from './auth-screen-query-provider';
import {
  AuthProvider,
  useAuth,
  type AuthMode,
  type AuthResult,
  type AuthSession,
  type AuthSnapshot,
} from '../..';
import { AuthScreen } from '../auth-screen';
import { siteStatus } from './auth-screen-test-fixture';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: new URLSearchParams() }));
vi.mock('../../../../lib/navigation', async () => ({
  useRouter: () => navigation,
  Link: (await import('next/link')).default,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.search,
}));
const formActions = vi.hoisted(() => ({
  registerAuthAction: vi.fn(),
}));
vi.mock('../../store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => task(),
}));

beforeEach(() => {
  navigation.replace.mockReset();
  navigation.search = new URLSearchParams();
  formActions.registerAuthAction.mockReset();
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function mockChannel() {
      return { close: vi.fn(), addEventListener: vi.fn(), postMessage: vi.fn() };
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

function SessionProbe() {
  const auth = useAuth();
  return (
    <output data-testid="auth-state">
      {auth.status}:{auth.sessionOrigin}
    </output>
  );
}

test.each(['authenticated', 'restoring'] as const)(
  'an initially %s session still redirects after it is confirmed',
  async (initial) => {
    const session: AuthSession = {
      user: { id: '42', username: 'alice', displayName: 'Alice' },
      accessExpiresAt: Date.now() + 900000,
      sessionExpiresAt: Date.now() + 86400000,
    };
    const snapshot: AuthSnapshot =
      initial === 'authenticated' ? { status: initial, session } : { status: initial };
    const actions = {
      restore: vi.fn().mockResolvedValue({ ok: true, data: session }),
      login: vi.fn(),
      logout: vi.fn(),
    };
    render(
      <TestLocaleProvider>
        <AuthProvider actions={actions} initialSnapshot={snapshot}>
          <AuthScreen
            actions={formActions}
            mode="login"
            siteStatusUpdatedAt={1}
            siteStatus={{ ok: true, data: siteStatus }}
          />
        </AuthProvider>
        <Toaster />
      </TestLocaleProvider>,
    );
    await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console'));
    expect(screen.queryByRole('form')).not.toBeInTheDocument();
  },
);

test.each(['mode', 'target', 'unmount-remount', 'late-remount', 'history'] as const)(
  'old login success cannot navigate after %s changes with the real provider',
  async (boundary) => {
    navigation.replace.mockClear();
    navigation.search = new URLSearchParams({ next: '/console/usage' });
    const user = userEvent.setup();
    const pending = Promise.withResolvers<AuthResult<AuthSession>>();
    const actions = {
      restore: vi.fn().mockResolvedValue({ ok: true, data: null }),
      login: vi.fn().mockReturnValue(pending.promise),
      logout: vi.fn().mockResolvedValue({ ok: true, data: null }),
    };
    function Wrapper({ mode, mounted = true }: { mode: AuthMode; mounted?: boolean }) {
      return (
        <TestLocaleProvider>
          <AuthProvider actions={actions} initialSnapshot={{ status: 'anonymous' }}>
            <SessionProbe />
            {mounted && (
              <AuthScreen
                actions={formActions}
                key={boundary === 'unmount-remount' ? mode : 'screen'}
                mode={mode}
                siteStatusUpdatedAt={1}
                siteStatus={{ ok: true, data: siteStatus }}
              />
            )}
          </AuthProvider>
          <Toaster />
        </TestLocaleProvider>
      );
    }
    const view = render(<Wrapper mode="login" />);
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(actions.login).toHaveBeenCalledOnce();
    if (boundary === 'target') {
      navigation.search = new URLSearchParams({ next: '/console/keys' });
      view.rerender(<Wrapper mode="login" />);
    } else if (boundary === 'history') {
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    } else if (boundary === 'late-remount') {
      view.rerender(<Wrapper mode="register" mounted={false} />);
    } else {
      view.rerender(<Wrapper mode="register" />);
      expect(screen.getByRole('button', { name: 'Create account' })).toBeVisible();
    }
    await act(async () => {
      pending.resolve({
        ok: true,
        data: {
          user: { id: '42', username: 'alice', displayName: 'Alice' },
          accessExpiresAt: Date.now() + 900000,
          sessionExpiresAt: Date.now() + 86400000,
        },
      });
      await pending.promise;
    });
    if (boundary === 'late-remount') view.rerender(<Wrapper mode="register" />);
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(screen.getByTestId('auth-state')).toHaveTextContent('authenticated:cancelled-login');
    expect(screen.getByRole('form')).toBeVisible();
  },
);

test.each([true, false])(
  'returning to the page preserves credentials when restoration succeeds=%s',
  async (success) => {
    navigation.replace.mockClear();
    const user = userEvent.setup();
    const pending = Promise.withResolvers<AuthResult<AuthSession | null>>();
    const actions = {
      restore: vi.fn().mockReturnValue(pending.promise),
      login: vi.fn(),
      logout: vi.fn(),
    };
    render(
      <TestLocaleProvider>
        <AuthProvider actions={actions} initialSnapshot={{ status: 'anonymous' }}>
          <AuthScreen
            actions={formActions}
            mode="register"
            siteStatusUpdatedAt={1}
            siteStatus={{ ok: true, data: siteStatus }}
          />
        </AuthProvider>
        <Toaster />
      </TestLocaleProvider>,
    );
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('visible');
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(actions.restore).toHaveBeenCalledOnce();
    fireEvent.submit(screen.getByRole('form', { hidden: true }));
    expect(formActions.registerAuthAction).not.toHaveBeenCalled();
    await act(async () => {
      pending.resolve(
        success ? { ok: true, data: null } : { ok: false, error: { kind: 'network' } },
      );
      await pending.promise;
    });
    expect(screen.getByLabelText('Username')).toHaveValue('alice');
    expect(screen.getByLabelText('Password')).toHaveValue('private-secret-example');
  },
);

test('a session discovered from another tab still redirects an anonymous login page', async () => {
  const channel = Object.assign(new EventTarget(), { postMessage: vi.fn(), close: vi.fn() });
  vi.stubGlobal(
    'BroadcastChannel',
    vi.fn(function createChannel() {
      return channel;
    }),
  );
  const actions = {
    restore: vi.fn().mockResolvedValue({
      ok: true,
      data: {
        user: { id: '42', username: 'alice', displayName: 'Alice' },
        accessExpiresAt: Date.now() + 900000,
        sessionExpiresAt: Date.now() + 86400000,
      },
    }),
    login: vi.fn(),
    logout: vi.fn(),
  };
  render(
    <TestLocaleProvider>
      <AuthProvider actions={actions} initialSnapshot={{ status: 'anonymous' }}>
        <AuthScreen
          actions={formActions}
          mode="login"
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
      </AuthProvider>
      <Toaster />
    </TestLocaleProvider>,
  );
  act(() => {
    channel.dispatchEvent(new MessageEvent('message', { data: { type: 'changed' } }));
  });
  await waitFor(() => expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console'));
});
