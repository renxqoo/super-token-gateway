import { installSiteStatusFetch } from './auth-screen-query-provider';
import { Toaster } from '../../../../components/ui/toast';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, expect, test, vi } from 'vitest';
import type * as AuthModule from '../..';
import { TestLocaleProvider } from './auth-screen-query-provider';
import { useAuth, type AuthResult, type AuthSiteStatus } from '../..';
import { AuthScreen } from '../auth-screen';
import { createScreenAuthView, siteStatus } from './auth-screen-test-fixture';

const readStatus = vi.hoisted(() => vi.fn());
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
  installSiteStatusFetch(readStatus);
  navigation.replace.mockReset();
  navigation.search = new URLSearchParams();
  actions.registerAuthAction.mockReset().mockResolvedValue({ ok: true, data: null });
  readStatus.mockReset().mockResolvedValue({ ok: true, data: siteStatus });
  vi.mocked(useAuth).mockReturnValue(createScreenAuthView());
});

afterEach(() => vi.unstubAllGlobals());

test.each(['login', 'register'] as const)(
  'a configuration failure appears only after submitting the %s form and preserves entered credentials',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    vi.mocked(useAuth).mockReturnValue(auth);
    readStatus.mockResolvedValue({ ok: false, error: { kind: 'configuration' } });
    render(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: false, error: { kind: 'configuration' } }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(readStatus).not.toHaveBeenCalled();
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    await user.click(
      screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
    );
    expect(
      (
        await screen.findByText('Sign-in is temporarily unavailable. Please try again later.')
      ).closest('[role="alert"]'),
    ).not.toBeNull();
    expect(screen.getByLabelText('Username')).toHaveValue('alice');
    expect(screen.getByLabelText('Password')).toHaveValue('private-secret-example');
    expect(screen.getByRole('form')).toBeVisible();
    expect(readStatus).toHaveBeenCalledOnce();
    expect(auth.login).not.toHaveBeenCalled();
    expect(actions.registerAuthAction).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  },
);

test('checking sign-in options during submission keeps the form visible and prevents duplicate login attempts', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  const pending = Promise.withResolvers<AuthResult<AuthSiteStatus>>();
  readStatus.mockReturnValue(pending.promise);
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: false, error: { kind: 'network' } }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  fireEvent.submit(screen.getByRole('form'));
  fireEvent.submit(screen.getByRole('form'));
  expect(readStatus).toHaveBeenCalledOnce();
  expect(screen.getByRole('form')).toBeVisible();
  expect(screen.getByLabelText('Username')).toHaveValue('alice');
  expect(screen.getByLabelText('Password')).toHaveValue('secret');
  expect(screen.getByRole('button', { name: 'Logging in…' })).toBeDisabled();
  expect(auth.login).not.toHaveBeenCalled();
  await act(async () => {
    pending.resolve({ ok: true, data: siteStatus });
    await pending.promise;
  });
  expect(auth.login).toHaveBeenCalledExactlyOnceWith(
    { username: 'alice', password: 'secret' },
    expect.any(AbortSignal),
  );
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console');
});

test('submitting again after an options transport failure recovers without losing or retyping credentials', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  readStatus
    .mockRejectedValueOnce(new Error('private transport detail'))
    .mockRejectedValueOnce(new Error('private transport detail'));
  render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: false, error: { kind: 'network' } }}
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
  expect(screen.queryByText('private transport detail')).not.toBeInTheDocument();
  expect(auth.login).not.toHaveBeenCalled();
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(readStatus).toHaveBeenCalledTimes(3);
  expect(auth.login).toHaveBeenCalledExactlyOnceWith(
    { username: 'alice', password: 'secret' },
    expect.any(AbortSignal),
  );
  expect(navigation.replace).toHaveBeenCalledExactlyOnceWith('/console');
});

test.each(['login', 'register'] as const)(
  'recovering disabled %s options never calls an authentication mutation',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    vi.mocked(useAuth).mockReturnValue(auth);
    readStatus.mockResolvedValue({
      ok: true,
      data: { ...siteStatus, passwordLoginEnabled: false, registerEnabled: false },
    });
    render(
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode={mode}
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: false, error: { kind: 'network' } }}
        />
        <Toaster />
      </TestLocaleProvider>,
    );
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'private-secret-example');
    await user.click(
      screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
    );
    await waitFor(() => expect(screen.getByLabelText('Username')).toBeDisabled());
    expect(auth.login).not.toHaveBeenCalled();
    expect(actions.registerAuthAction).not.toHaveBeenCalled();
  },
);

test('leaving the page while sign-in options load cannot submit credentials or navigate later', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  const pending = Promise.withResolvers<AuthResult<AuthSiteStatus>>();
  readStatus.mockReturnValue(pending.promise);
  const view = render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: false, error: { kind: 'network' } }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  view.unmount();
  await act(async () => {
    pending.resolve({ ok: true, data: siteStatus });
    await pending.promise;
  });
  expect(auth.login).not.toHaveBeenCalled();
  expect(navigation.replace).not.toHaveBeenCalled();
});

test('switching to registration while sign-in options load cancels the previous login submission', async () => {
  const user = userEvent.setup();
  const auth = createScreenAuthView();
  vi.mocked(useAuth).mockReturnValue(auth);
  const pending = Promise.withResolvers<AuthResult<AuthSiteStatus>>();
  readStatus.mockReturnValue(pending.promise);
  const view = render(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="login"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: false, error: { kind: 'network' } }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alice');
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  view.rerender(
    <TestLocaleProvider>
      <AuthScreen
        actions={actions}
        mode="register"
        siteStatusUpdatedAt={1}
        siteStatus={{ ok: false, error: { kind: 'network' } }}
      />
      <Toaster />
    </TestLocaleProvider>,
  );
  expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
  await act(async () => {
    pending.resolve({ ok: true, data: siteStatus });
    await pending.promise;
  });
  expect(screen.getByLabelText('Username')).toHaveValue('');
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(auth.login).not.toHaveBeenCalled();
  expect(actions.registerAuthAction).not.toHaveBeenCalled();
  expect(navigation.replace).not.toHaveBeenCalled();
});

test.each(['login', 'register'] as const)(
  'recovering %s options with verification enabled never submits before the new challenge',
  async (mode) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    vi.mocked(useAuth).mockReturnValue(auth);
    readStatus.mockResolvedValue({
      ok: true,
      data: { ...siteStatus, turnstile: { siteKey: 'public-key' } },
    });
    window.turnstile = { render: vi.fn(() => 'widget'), remove: vi.fn() };
    try {
      render(
        <TestLocaleProvider>
          <AuthScreen
            actions={actions}
            mode={mode}
            siteStatusUpdatedAt={1}
            siteStatus={{ ok: false, error: { kind: 'network' } }}
          />
        </TestLocaleProvider>,
      );
      await user.type(screen.getByLabelText('Username'), 'alice');
      await user.type(screen.getByLabelText('Password'), 'private-password');
      await user.click(
        screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
      );
      expect(await screen.findByRole('group', { name: 'Security verification' })).toBeVisible();
      expect(
        screen.getByRole('button', { name: mode === 'login' ? 'Log in' : 'Create account' }),
      ).toBeDisabled();
      expect(screen.getByRole('alert')).toHaveTextContent('Complete the security verification.');
      expect(auth.login).not.toHaveBeenCalled();
      expect(actions.registerAuthAction).not.toHaveBeenCalled();
    } finally {
      delete window.turnstile;
    }
  },
);

test.each(['return-target', 'history'] as const)(
  '%s navigation while options load cancels the old read without updating the form or submitting',
  async (change) => {
    const user = userEvent.setup();
    const auth = createScreenAuthView();
    vi.mocked(useAuth).mockReturnValue(auth);
    const pending = Promise.withResolvers<AuthResult<AuthSiteStatus>>();
    readStatus.mockReturnValue(pending.promise);
    const form = () => (
      <TestLocaleProvider>
        <AuthScreen
          actions={actions}
          mode="login"
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: false, error: { kind: 'network' } }}
        />
        <Toaster />
      </TestLocaleProvider>
    );
    const view = render(form());
    await user.type(screen.getByLabelText('Username'), 'alice');
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    if (change === 'return-target') {
      navigation.search = new URLSearchParams({ next: '/console/usage' });
      view.rerender(form());
    } else
      act(() => {
        window.dispatchEvent(new PopStateEvent('popstate'));
      });
    expect(vi.mocked(fetch).mock.calls[0][1]?.signal?.aborted).toBe(true);
    await act(async () => {
      pending.resolve({ ok: true, data: { ...siteStatus, passwordLoginEnabled: false } });
      await pending.promise;
    });
    expect(screen.getByLabelText('Username')).toBeEnabled();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(auth.login).not.toHaveBeenCalled();
    expect(actions.registerAuthAction).not.toHaveBeenCalled();
    expect(navigation.replace).not.toHaveBeenCalled();
  },
);

test.each(['configuration', 'invalid-response'] as const)(
  'a %s refresh after a registration mode change cannot reuse the stale password-only form',
  async (kind) => {
    actions.registerAuthAction.mockResolvedValueOnce({
      ok: false,
      error: { kind: 'unsupported', upstreamCode: 'registration_changed' },
    });
    readStatus.mockResolvedValueOnce({ ok: false, error: { kind } }).mockResolvedValueOnce({
      ok: true,
      data: { ...siteStatus, emailVerificationRequired: true },
    });
    const user = await submitPasswordRegistration();
    await waitFor(() => expect(readStatus).toHaveBeenCalledOnce());
    await waitFor(() =>
      expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled(),
    );
    await user.click(screen.getByRole('button', { name: 'Create account' }));
    expect(await screen.findByLabelText('Email address')).toBeVisible();
    expect(actions.registerAuthAction).toHaveBeenCalledOnce();
    expect(readStatus).toHaveBeenCalledTimes(2);
    expect(screen.getByLabelText('Username')).toHaveValue('alice');
    expect(screen.getByLabelText('Password')).toHaveValue('private-secret-example');
    expect(navigation.replace).not.toHaveBeenCalled();
  },
);

test.each(['network', 'timeout'] as const)(
  'a confirmed preflight %s leaves password registration retryable without claiming an uncertain result',
  async (kind) => {
    actions.registerAuthAction.mockResolvedValue({ ok: false, error: { kind } });
    await submitPasswordRegistration();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      kind === 'network' ? 'Unable to connect' : 'The request timed out',
    );
    expect(screen.queryByText(/couldn’t confirm registration/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create account' })).toBeEnabled();
  },
);

async function submitPasswordRegistration() {
  const user = userEvent.setup();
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
  return user;
}
