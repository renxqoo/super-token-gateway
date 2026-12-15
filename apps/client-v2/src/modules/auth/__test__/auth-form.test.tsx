import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test, vi } from 'vitest';
import { AuthForm } from '../auth-form';
import type { AuthResult, AuthSession } from '../auth-contract';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps, siteStatus } from './auth-ui-test-fixtures';

test('empty login blocks submission, announces errors and focuses the username field', async () => {
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="login" {...props} />
    </AuthTestProvider>,
  );
  fireEvent.click(screen.getByRole('button', { name: 'Log in' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(await screen.findAllByRole('alert')).toHaveLength(2);
  expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Username')).toHaveFocus();
  expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
});

test('short existing login passwords are submitted unchanged and clear only after success', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  const writeStorage = vi.spyOn(Storage.prototype, 'setItem');
  render(
    <AuthTestProvider>
      <AuthForm mode="login" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), '  alex  ');
  await user.type(screen.getByLabelText('Password'), ' x ');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({ username: '  alex  ', password: ' x ' });
  expect(screen.getByLabelText('Password')).toHaveValue('');
  expect(writeStorage).not.toHaveBeenCalled();
  expect(screen.queryByLabelText('Email address')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Logging in…' })).toBeDisabled();
  fireEvent.submit(screen.getByRole('form'));
  expect(props.onSubmit).toHaveBeenCalledTimes(1);
});

test('pending login blocks duplicate submissions and preserves the password until success', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  let finish!: (result: AuthResult<AuthSession | null>) => void;
  props.onSubmit.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  render(
    <AuthTestProvider>
      <AuthForm mode="login" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alex');
  await user.type(screen.getByLabelText('Password'), 'secret');
  fireEvent.submit(screen.getByRole('form'));
  fireEvent.submit(screen.getByRole('form'));
  expect(await screen.findByRole('button', { name: 'Logging in…' })).toBeDisabled();
  expect(props.onSubmit).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText('Password')).toHaveValue('secret');
  await act(async () => {
    finish({ ok: true, data: null });
    await Promise.resolve();
  });
  expect(screen.getByLabelText('Password')).toHaveValue('');
});

test('business failure preserves inputs and shows a persistent inline error without moving keyboard focus', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  props.onSubmit.mockResolvedValue({
    ok: false,
    error: { kind: 'business', message: '<b>Please retry</b>' },
  });
  render(
    <AuthTestProvider>
      <AuthForm mode="login" initialUsername="alex" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  const message = await screen.findByText('<b>Please retry</b>');
  expect(message.closest('[role="alert"]')).not.toBeNull();
  expect(message.querySelector('b')).toBeNull();
  expect(screen.getByRole('button', { name: 'Log in' })).toHaveFocus();
  expect(screen.getByLabelText('Username')).toHaveValue('alex');
  expect(screen.getByLabelText('Password')).toHaveValue('secret');
});

test.each([
  {
    error: { kind: 'validation', field: 'password' },
    message: 'Enter your password',
  },
  {
    error: { kind: 'business', field: 'password', message: 'Choose another password.' },
    message: 'Choose another password.',
  },
] as const)(
  'unchanged retry after a $error.kind field error keeps its specific error visible and focuses the field',
  async ({ error, message }) => {
    const user = userEvent.setup();
    const props = createFormProps();
    props.onSubmit.mockResolvedValue({ ok: false, error });
    render(
      <AuthTestProvider>
        <AuthForm mode="login" initialUsername="alex" {...props} />
      </AuthTestProvider>,
    );
    await user.type(screen.getByLabelText('Password'), 'secret');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect((await screen.findByText(message)).closest('[role="alert"]')).not.toBeNull();
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(screen.getByLabelText('Password')).toHaveFocus();
    expect(props.onSubmit).toHaveBeenCalledTimes(1);
  },
);

test('thrown action failures show a localized network error and permit retry', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  props.onSubmit.mockRejectedValue(new Error('internal detail'));
  render(
    <AuthTestProvider>
      <AuthForm mode="login" initialUsername="alex" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Password'), 'secret');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(await screen.findByRole('alert')).toBeVisible();
  expect(screen.queryByText('internal detail')).not.toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
});

test('disabled password login cannot invoke the server action', () => {
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm
        mode="login"
        {...props}
        siteStatus={{ ...siteStatus, passwordLoginEnabled: false }}
      />
    </AuthTestProvider>,
  );
  expect(screen.getByLabelText('Username')).toBeDisabled();
  expect(screen.getByRole('button', { name: 'Log in' })).toBeDisabled();
  fireEvent.submit(screen.getByRole('form'));
  expect(props.onSubmit).not.toHaveBeenCalled();
});

test('registration rejects blank usernames and short passwords', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), '   ');
  await user.type(screen.getByLabelText('Password'), 'short');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Username')).toHaveFocus();
  await user.clear(screen.getByLabelText('Username'));
  await user.type(screen.getByLabelText('Username'), 'reader');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Password')).toHaveFocus();
  expect(screen.getByRole('form').querySelector('[role="alert"]')).not.toBeNull();
});

test('registration submits only username and unmodified password', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), 'alexb');
  await user.type(screen.getByLabelText('Password'), '               ');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({
    username: 'alexb',
    password: '               ',
  });
  expect(screen.getByLabelText('Password')).toHaveValue('');
});

test('registration accepts the native username maximum and Unicode password limits', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  const username = 'a'.repeat(20);
  const password = '🌟'.repeat(32);
  expect(screen.getByLabelText('Username')).not.toHaveAttribute('maxlength');
  expect(screen.getByLabelText('Password')).not.toHaveAttribute('maxlength');
  await user.type(screen.getByLabelText('Username'), username);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({ username, password });
});

test('registration rejects a multibyte password below eight characters even if it has twelve bytes', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" initialUsername="alex" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Password'), '🌟'.repeat(3));
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByRole('form').querySelector('[role="alert"]')).not.toBeNull();
});

test('native login accepts 20-character usernames and enforces 128-character passwords', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="login" {...props} />
    </AuthTestProvider>,
  );
  const username = 'a'.repeat(20);
  await user.type(screen.getByLabelText('Username'), username);
  await user.type(screen.getByLabelText('Password'), '😀'.repeat(129));
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Password')).toHaveAttribute('aria-invalid', 'true');
  await user.clear(screen.getByLabelText('Password'));
  const password = '😀'.repeat(32);
  await user.type(screen.getByLabelText('Password'), password);
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({ username, password });
});

test.each(['registerEnabled', 'passwordRegisterEnabled'] as const)(
  'closed %s prevents registration',
  (flag) => {
    const props = createFormProps();
    render(
      <AuthTestProvider>
        <AuthForm mode="register" {...props} siteStatus={{ ...siteStatus, [flag]: false }} />
      </AuthTestProvider>,
    );
    expect(screen.getByRole('button', { name: 'Create account' })).toBeDisabled();
    fireEvent.submit(screen.getByRole('form'));
    expect(props.onSubmit).not.toHaveBeenCalled();
  },
);
