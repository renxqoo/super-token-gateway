import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, expect, test, vi } from 'vitest';
import { TestLocaleProvider } from '../../../i18n/testing/locale-provider';
import { Toaster } from '../../../components/ui/toast';
import { AuthAccountMenu } from '../auth-account-menu';
import { useAuth } from '../session';
import type { AuthResult } from '../auth-contract';
import { createAccountAuthView } from './create-account-auth-view';

vi.mock('../session', () => ({ useAuth: vi.fn() }));

beforeEach(() => vi.mocked(useAuth).mockReturnValue(createAccountAuthView()));

test('an unavailable account exposes sign-in navigation instead of a sign-out action', () => {
  vi.mocked(useAuth).mockReturnValue({
    ...createAccountAuthView(),
    status: 'unavailable',
    isLogin: false,
    user: null,
    error: { kind: 'network' },
  });
  render(
    <TestLocaleProvider>
      <AuthAccountMenu label="Account" className="" />
    </TestLocaleProvider>,
  );
  expect(screen.getByRole('link', { name: 'Log in' })).toHaveAttribute('href', '/login');
  expect(screen.queryByRole('button', { name: 'Account' })).not.toBeInTheDocument();
});

test.each(['Escape', 'outside click'] as const)(
  'pending sign-out can be dismissed by %s without allowing duplicate requests',
  async (dismissal) => {
    const user = userEvent.setup();
    const pending = Promise.withResolvers<AuthResult<null>>();
    const auth = createAccountAuthView();
    vi.mocked(auth.logout).mockReturnValue(pending.promise);
    vi.mocked(useAuth).mockReturnValue(auth);
    render(
      <TestLocaleProvider>
        <AuthAccountMenu label="Account" className="" />
        <Toaster />
      </TestLocaleProvider>,
    );
    const trigger = screen.getByRole('button', { name: 'Account' });
    await user.click(trigger);
    const logout = await screen.findByRole('menuitem', { name: 'Sign out' });
    fireEvent.click(logout);
    fireEvent.click(logout);
    expect(auth.logout).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('menuitem', { name: 'Signing out…' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(screen.getByRole('menu')).toHaveAttribute('aria-busy', 'true');
    if (dismissal === 'Escape') await user.keyboard('{Escape}');
    else await user.click(document.body);
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
    if (dismissal === 'Escape') await waitFor(() => expect(trigger).toHaveFocus());
    await user.click(trigger);
    const waiting = await screen.findByRole('menuitem', { name: 'Signing out…' });
    expect(waiting).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(waiting);
    expect(auth.logout).toHaveBeenCalledTimes(1);
    await act(async () => {
      pending.resolve({ ok: true, data: null });
      await pending.promise;
    });
    await waitFor(() => expect(screen.queryByRole('menu')).not.toBeInTheDocument());
  },
);

test('failed sign-out preserves the account and announces localized toast feedback', async () => {
  const user = userEvent.setup();
  const auth = createAccountAuthView();
  vi.mocked(auth.logout).mockResolvedValue({ ok: false, error: { kind: 'network' } });
  vi.mocked(useAuth).mockReturnValue(auth);
  render(
    <TestLocaleProvider>
      <AuthAccountMenu label="Account" className="" />
      <Toaster />
    </TestLocaleProvider>,
  );
  await user.click(screen.getByRole('button', { name: 'Account' }));
  await user.click(await screen.findByRole('menuitem', { name: 'Sign out' }));
  const message = await screen.findByText(
    'Unable to connect. Check your connection and try again.',
  );
  expect(message.closest('[data-slot="toast"]')).not.toBeNull();
  expect(screen.getByText('alice')).toBeVisible();
  expect(screen.getByRole('menuitem', { name: 'Sign out' })).not.toHaveAttribute(
    'aria-disabled',
    'true',
  );
});

test('the account menu keeps the profile and sign-out actions without displaying the user ID', async () => {
  const user = userEvent.setup();
  render(
    <TestLocaleProvider>
      <AuthAccountMenu
        label="Account"
        className=""
        profileLink={{ href: '/console/profile', label: 'Personal profile' }}
      />
    </TestLocaleProvider>,
  );

  await user.click(screen.getByRole('button', { name: 'Account' }));
  const menu = within(await screen.findByRole('menu'));
  expect(menu.getByText('alice')).toBeVisible();
  expect(menu.getByRole('menuitem', { name: 'Personal profile' })).toHaveAttribute(
    'href',
    '/console/profile',
  );
  expect(menu.getByRole('menuitem', { name: 'Sign out' })).toBeVisible();
  expect(menu.queryByText('42', { exact: true })).not.toBeInTheDocument();
});
