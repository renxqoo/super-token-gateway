import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import type * as AuthModule from '../..';
import { TestLocaleProvider } from './auth-screen-query-provider';
import { useAuth, type AuthMode } from '../..';
import { AuthScreen } from '../auth-screen';
import { Toaster } from '../../../../components/ui/toast';
import { createScreenAuthView, siteStatus } from './auth-screen-test-fixture';

const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: new URLSearchParams() }));
const actions = vi.hoisted(() => ({
  registerAuthAction: vi.fn(),
}));
vi.mock('../../../../lib/navigation', async () => ({
  useRouter: () => navigation,
  Link: (await import('next/link')).default,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.search,
}));
vi.mock('../../session', async (importOriginal) => {
  const original = await importOriginal<typeof AuthModule>();
  return { ...original, useAuth: vi.fn() };
});

beforeEach(() => {
  navigation.replace.mockReset();
  navigation.search = new URLSearchParams();
  actions.registerAuthAction.mockReset().mockResolvedValue({ ok: true, data: null });
  vi.mocked(useAuth).mockReturnValue(createScreenAuthView());
});

test('registration returns to login with an in-memory username without signing in or persisting credentials', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  navigation.search = new URLSearchParams({ next: '/console/keys' });
  const write = vi.spyOn(Storage.prototype, 'setItem');
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="register"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'private-secret-example');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(actions.registerAuthAction).toHaveBeenCalledExactlyOnceWith({
    username: 'alice',
    password: 'private-secret-example',
  });
  expect(auth.rememberRegistration).toHaveBeenCalledExactlyOnceWith('alice');
  expect(auth.login).not.toHaveBeenCalled();
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/login?next=%2Fconsole%2Fkeys');
  expect(write).not.toHaveBeenCalled();
});

test.each([
  ['/console/usage?range=30#requests', '/console/usage?range=30#requests'],
  ['https://attacker.example/console', '/console'],
  ['/login?next=/console', '/console'],
])('successful login sanitizes return target %s before navigation', async (next, target) => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  navigation.search = new URLSearchParams({ next });
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(auth.login).toHaveBeenCalledExactlyOnceWith(
    { username: 'alice', password: 'secret' },
    expect.any(AbortSignal),
  );
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith(target);
  expect(actions.registerAuthAction).not.toHaveBeenCalled();
});

test('an existing authenticated session redirects to the safe target without exposing another form', () => {
  const auth = createScreenAuthView({
    status: 'authenticated',
    session: {
      user: { id: '42', username: 'alice', displayName: 'Alice' },
      accessExpiresAt: 100000,
      sessionExpiresAt: 200000,
    },
  });
  vi.mocked(useAuth).mockReturnValue(auth);
  navigation.search = new URLSearchParams({ next: '//attacker.example' });
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console');
  expect(screen.queryByRole('form')).not.toBeInTheDocument();
  expect(screen.getByRole('status', { name: 'Restoring your session…' })).toBeVisible();
  expect(auth.login).not.toHaveBeenCalled();
});

test('a remembered registration username is prefilled only from the current auth view', () => {
  const auth = createScreenAuthView();
  auth.registeredUsername = 'alice';
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  expect(screen.queryByText('Account created. Log in to continue.')).not.toBeInTheDocument();
  expect(screen.getByLabelText('Username')).toHaveValue('alice');
  expect(screen.getByLabelText('Password')).toHaveValue('');
});

test('a rejected registration transport keeps entered credentials and never navigates or remembers the username', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  actions.registerAuthAction.mockRejectedValue(new Error('private transport detail'));
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="register"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'private-secret-example');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(
    (
      await screen.findByText(
        'We couldn’t confirm registration. Try logging in before registering again.',
      )
    ).closest('[role="alert"]'),
  ).not.toBeNull();
  expect(screen.getByLabelText('Password')).toHaveValue('private-secret-example');
  expect(auth.rememberRegistration).not.toHaveBeenCalled();
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(screen.queryByText('private transport detail')).not.toBeInTheDocument();
});

test('a rejected login transport shows safe feedback and leaves navigation unchanged', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(auth.login).mockRejectedValue(new Error('private transport detail'));
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: true, data: siteStatus }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(
    (await screen.findByText('Unable to connect. Check your connection and try again.')).closest(
      '[role="alert"]',
    ),
  ).not.toBeNull();
  expect(screen.getByLabelText('Password')).toHaveValue('secret');
  expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(screen.queryByText('private transport detail')).not.toBeInTheDocument();
});

test.each<AuthMode>(['register', 'login'])(
  'a pending %s success after unmount cannot navigate or remember credentials',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    const pending = pendingSubmission(auth, mode);
    vi.mocked(useAuth).mockReturnValue(auth);
    const view = render(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    await user.click(
      screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
    );
    expect(mode === 'login' ? auth.login : actions.registerAuthAction).toHaveBeenCalledOnce();
    view.unmount();
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(auth.rememberRegistration).not.toHaveBeenCalled();
  },
);

test.each<AuthMode>(['register', 'login'])(
  'switching mode makes the previous %s submission unable to navigate or remember its username',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    const pending = pendingSubmission(auth, mode);
    vi.mocked(useAuth).mockReturnValue(auth);
    const view = render(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    await user.click(
      screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
    );
    view.rerender(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode === 'login' ? 'register' : 'login'}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(auth.rememberRegistration).not.toHaveBeenCalled();
  },
);

test.each<AuthMode>(['register', 'login'])(
  'changing the safe return target prevents the old %s success from using stale navigation',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    const pending = pendingSubmission(auth, mode);
    vi.mocked(useAuth).mockReturnValue(auth);
    navigation.search = new URLSearchParams({ next: '/console/usage' });
    const view = render(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    await user.click(
      screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
    );
    navigation.search = new URLSearchParams({ next: '/console/keys' });
    view.rerender(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: true, data: siteStatus }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await act(async () => {
      pending.resolve();
      await pending.promise;
    });
    expect(navigation.replace).not.toHaveBeenCalled();
    expect(auth.rememberRegistration).not.toHaveBeenCalled();
  },
);

function pendingSubmission(auth: ReturnType<typeof useAuth>, mode: AuthMode) {
  const pending = Promise.withResolvers<void>();
  if (mode === 'register')
    actions.registerAuthAction.mockImplementation(async () => {
      await pending.promise;
      return { ok: true, data: null };
    });
  else
    vi.mocked(auth.login).mockImplementation(async () => {
      await pending.promise;
      return {
        ok: true,
        data: {
          user: { id: '42', username: 'alice', displayName: 'Alice' },
          accessExpiresAt: 100000,
          sessionExpiresAt: 200000,
        },
      };
    });
  return pending;
}

test('a fresh SSR configuration during login does not cancel the current authentication submission', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  const pending = pendingSubmission(auth, 'login');
  vi.mocked(useAuth).mockReturnValue(auth);
  const view = render(loginForm(1));
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  view.rerender(loginForm(2));
  await act(async () => {
    pending.resolve();
    await pending.promise;
  });
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console');
});

function loginForm(at: number) {
  return (
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={at}
        siteStatus={{ ok: true, data: siteStatus }}
      />
    </TestLocaleProvider>
  );
}
