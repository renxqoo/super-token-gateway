import { installSiteStatusFetch } from './auth-screen-query-provider';
import { Toaster } from '../../../../components/ui/toast';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, afterEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from './auth-screen-query-provider';
import {
  AuthProvider,
  useAuth,
  type AuthResult,
  type AuthSession,
  type AuthSiteStatus,
} from '../..';
import { AuthScreen } from '../auth-screen';
import { siteStatus } from './auth-screen-test-fixture';

const readStatus = vi.hoisted(() => vi.fn());
const navigation = vi.hoisted(() => ({ replace: vi.fn(), search: new URLSearchParams() }));
const actions = vi.hoisted(() => ({
  registerAuthAction: vi.fn(),
}));
const lockState = vi.hoisted(() => ({ tail: Promise.resolve() }));
vi.mock('../../../../lib/navigation', async () => ({
  useRouter: () => navigation,
  Link: (await import('next/link')).default,
}));
vi.mock('next/navigation', () => ({
  useSearchParams: () => navigation.search,
}));
vi.mock('next/script', () => ({ default: () => null }));
vi.mock('../../store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<unknown>) => {
    const operation = lockState.tail.then(task);
    lockState.tail = operation.then(() => void 0);
    return operation;
  },
}));

beforeEach(() => installSiteStatusFetch(readStatus));
afterEach(() => vi.unstubAllGlobals());

function StatusProbe() {
  const auth = useAuth();
  return <output data-testid="session-status">{auth.status}</output>;
}

test('returning to the tab while configuration reloads must not strand a failed login in restoring', async () => {
  vi.stubGlobal('BroadcastChannel', void 0);
  const options = Promise.withResolvers<AuthResult<AuthSiteStatus>>();
  const restoration = Promise.withResolvers<AuthResult<AuthSession | null>>();
  readStatus.mockReturnValue(options.promise);
  const login = vi
    .fn()
    .mockResolvedValue({ ok: false, error: { kind: 'business', message: 'Wrong password' } });
  const restore = vi.fn().mockReturnValue(restoration.promise);
  const view = render(
    <TestLocaleProvider>
      <AuthProvider
        initialSnapshot={{ status: 'anonymous' }}
        actions={{ login, restore, logout: vi.fn() }}
      >
        <StatusProbe />
        <AuthScreen
          actions={actions}
          mode="login"
          siteStatusUpdatedAt={1}
          siteStatus={{ ok: false, error: { kind: 'network' } }}
        />
      </AuthProvider>
      <Toaster />
    </TestLocaleProvider>,
  );
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'incorrect' } });
  fireEvent.submit(screen.getByRole('form'));
  expect(readStatus).toHaveBeenCalledOnce();
  await act(async () => {
    document.dispatchEvent(new Event('visibilitychange'));
    await Promise.resolve();
  });
  expect(restore).toHaveBeenCalledOnce();
  expect(screen.getByTestId('session-status')).toHaveTextContent('restoring');
  await act(async () => {
    options.resolve({ ok: true, data: siteStatus });
    await options.promise;
  });
  expect(login).not.toHaveBeenCalled();
  await act(async () => {
    restoration.resolve({ ok: true, data: null });
    await restoration.promise;
  });
  await waitFor(() => expect(login).toHaveBeenCalledOnce());
  await act(async () => {
    await lockState.tail;
    await Promise.resolve();
  });
  expect(screen.getByTestId('session-status')).not.toHaveTextContent('restoring');
  expect(screen.getByRole('form')).toBeVisible();
  view.unmount();
});

test('a cancelled login must not regain navigation through recovery after a later login fails', async () => {
  navigation.replace.mockClear();
  vi.stubGlobal('BroadcastChannel', void 0);
  const session: AuthSession = {
    user: { id: '42', username: 'alice', displayName: 'Alice' },
    accessExpiresAt: Date.now() + 900000,
    sessionExpiresAt: Date.now() + 86400000,
  };
  const pending = Promise.withResolvers<AuthResult<AuthSession>>();
  const login = vi
    .fn()
    .mockReturnValueOnce(pending.promise)
    .mockResolvedValue({
      ok: false,
      error: { kind: 'business', message: 'Wrong password' },
    });
  const restore = vi.fn().mockResolvedValue({ ok: true, data: session });
  const authActions = { login, restore, logout: vi.fn() };
  function Wrapper({ scope }: { scope: string }) {
    return (
      <TestLocaleProvider>
        <AuthProvider initialSnapshot={{ status: 'anonymous' }} actions={authActions}>
          <StatusProbe />
          <AuthScreen
            actions={actions}
            key={scope}
            mode="login"
            siteStatusUpdatedAt={1}
            siteStatus={{ ok: true, data: siteStatus }}
          />
        </AuthProvider>
        <Toaster />
      </TestLocaleProvider>
    );
  }
  const view = render(<Wrapper scope="first" />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'alice' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'password' } });
  fireEvent.submit(screen.getByRole('form'));
  await waitFor(() => expect(login).toHaveBeenCalledOnce());
  view.rerender(<Wrapper scope="second" />);
  fireEvent.change(screen.getByLabelText('Username'), { target: { value: 'other' } });
  fireEvent.change(screen.getByLabelText('Password'), { target: { value: 'incorrect' } });
  fireEvent.submit(screen.getByRole('form'));
  await act(async () => {
    pending.resolve({ ok: true, data: session });
    await pending.promise;
  });
  await waitFor(() => expect(login).toHaveBeenCalledTimes(2));
  await waitFor(() => expect(restore).toHaveBeenCalledOnce());
  await act(async () => {
    await lockState.tail;
  });
  expect(screen.getByTestId('session-status')).toHaveTextContent('authenticated');
  expect(navigation.replace).not.toHaveBeenCalled();
  expect(screen.getByRole('form')).toBeVisible();
});
