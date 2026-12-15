import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { NextIntlClientProvider } from 'next-intl';
import { afterEach, expect, test, vi } from 'vitest';
import { readPublishedTestMessages } from '../../../../i18n/testing/published-messages';
import { testMessages } from '../../../../i18n/testing/messages';
import { GitHubLoginOption, GitHubLoginVerification } from '../github-login';
import type { AuthResult } from '../../auth-contract';
import type { GitHubVerificationActions, StartGitHubLogin } from '../github-login';

const { auth, console: consoleMessages } = readPublishedTestMessages('en');
const messages = {
  auth,
  authPage: testMessages.en.authPage,
  console: { profile: consoleMessages.profile },
};

vi.mock('../../store/request-auth-lock', () => ({
  requestAuthLock: (task: () => Promise<AuthResult<unknown>>) => task(),
}));

afterEach(() => vi.unstubAllGlobals());

test('GitHub is offered independently of the password form when the gateway enables it', async () => {
  const user = userEvent.setup();
  const start = vi.fn<StartGitHubLogin>().mockResolvedValue({ ok: true, data: '/en/login' });
  const assign = vi.spyOn(window.location, 'assign').mockImplementation(() => {});
  const status = {
    registerEnabled: false,
    passwordRegisterEnabled: false,
    emailVerificationRequired: false,
    passwordLoginEnabled: false,
  };
  const view = render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginOption
        start={start}
        target="/console/keys"
        status={{ ok: true, data: status }}
        stage={null}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).not.toBeInTheDocument();
  view.rerender(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginOption
        start={start}
        target="/console/keys"
        status={{ ok: true, data: { ...status, githubLoginEnabled: true } }}
        stage="failed"
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(auth.errors.business);
  expect(screen.getByText('or sign in with credentials')).toBeVisible();
  await user.click(screen.getByRole('button', { name: 'Continue with GitHub' }));
  const data = start.mock.calls[0]?.[0];
  expect(data?.get('locale')).toBe('en');
  expect(data?.get('next')).toBe('/console/keys');
  expect(assign).toHaveBeenCalledWith('/en/login');
  view.rerender(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginOption
        mode="register"
        start={start}
        target="/console/keys"
        status={{ ok: true, data: { ...status, githubLoginEnabled: true } }}
        stage={null}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByText('or register with email')).toBeVisible();
  view.rerender(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginOption
        start={start}
        target="/console/profile"
        stage="existing"
        status={{
          ok: true,
          data: { ...status, githubLoginEnabled: true, passwordLoginEnabled: true },
        }}
      />
    </NextIntlClientProvider>,
  );
  expect(screen.getByRole('alert')).toHaveTextContent(
    `${auth.login.submit} → ${consoleMessages.profile.title} → OAuth`,
  );
  expect(screen.queryByRole('button', { name: 'Continue with GitHub' })).not.toBeInTheDocument();
});

test('the MFA form verifies the entered code and restores navigation only after success', async () => {
  const user = userEvent.setup();
  const replace = vi.spyOn(window.location, 'replace').mockImplementation(() => {});
  const verify = vi
    .fn<GitHubVerificationActions['verify']>()
    .mockResolvedValueOnce({
      ok: false,
      error: { kind: 'business', message: 'private upstream error' },
    })
    .mockResolvedValueOnce({ ok: true, data: '/en/console/keys' });
  const beginPasskey = vi.fn<GitHubVerificationActions['beginPasskey']>();
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginVerification methods={['2fa']} actions={{ beginPasskey, verify }} />
    </NextIntlClientProvider>,
  );
  const code = screen.getByRole('textbox', { name: 'Verification code' });
  await user.type(code, '123456');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(await screen.findByRole('alert')).toHaveTextContent(auth.errors.business);
  expect(screen.queryByText('private upstream error')).not.toBeInTheDocument();
  expect(replace).not.toHaveBeenCalled();
  await user.clear(code);
  await user.type(code, 'ABCD-EFGH');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(verify.mock.calls).toEqual([['123456'], ['ABCD-EFGH']]);
  expect(beginPasskey).not.toHaveBeenCalled();
  expect(replace).toHaveBeenCalledExactlyOnceWith('/en/console/keys');
});

test('the Passkey-only challenge remains unsigned in when the browser cannot perform it', async () => {
  const user = userEvent.setup();
  vi.stubGlobal('PublicKeyCredential', null);
  const beginPasskey = vi.fn<GitHubVerificationActions['beginPasskey']>();
  const verify = vi.fn<GitHubVerificationActions['verify']>();
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <GitHubLoginVerification methods={['passkey']} actions={{ beginPasskey, verify }} />
    </NextIntlClientProvider>,
  );
  expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: consoleMessages.profile.passkey }));
  expect(await screen.findByRole('alert')).toHaveTextContent(auth.errors.unsupported);
  expect(beginPasskey).not.toHaveBeenCalled();
  expect(verify).not.toHaveBeenCalled();
});
