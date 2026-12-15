import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { AuthForm } from '../auth-form';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps } from './auth-ui-test-fixtures';

test('login rejects a username over 20 Unicode characters with an inline error', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="login" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), '😀'.repeat(21));
  await user.type(screen.getByLabelText('Password'), 'existing-password');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Username')).toHaveFocus();
  expect(screen.getByRole('form').querySelector('[role="alert"]')).not.toBeNull();
});

test('registration rejects padded usernames with an inline error instead of changing the account name', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Username'), ' reader ');
  await user.type(screen.getByLabelText('Password'), 'private-password');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).not.toHaveBeenCalled();
  expect(screen.getByLabelText('Username')).toHaveAttribute('aria-invalid', 'true');
  expect(screen.getByLabelText('Username')).toHaveFocus();
  expect(screen.getByLabelText('Username')).toHaveValue(' reader ');
});
