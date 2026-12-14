import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { AuthForm } from '../auth-form';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps } from './auth-ui-test-fixtures';

test('invalid registration identifies each field inline and clears the error after correction', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  render(
    <AuthTestProvider>
      <AuthForm mode="register" {...props} />
    </AuthTestProvider>,
  );
  const form = screen.getByRole('form');
  const username = screen.getByLabelText('Username');
  const password = screen.getByLabelText('Password');
  await user.type(username, ' padded ');
  await user.type(password, 'short');
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(within(form).getAllByRole('alert')).toHaveLength(2);
  expect(username).toHaveAccessibleDescription(/1.*20/);
  expect(password).toHaveAccessibleDescription(/8.*128/);
  expect(username).toHaveFocus();
  expect(props.onSubmit).not.toHaveBeenCalled();
  await user.clear(username);
  await user.type(username, 'reader');
  await user.clear(password);
  await user.type(password, 'abc12345');
  await waitFor(() => expect(within(form).queryAllByRole('alert')).toHaveLength(0));
  await user.click(screen.getByRole('button', { name: 'Create account' }));
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({
    username: 'reader',
    password: 'abc12345',
  });
  await waitFor(() => expect(password).toHaveValue(''));
  expect(within(form).queryByRole('alert')).not.toBeInTheDocument();
  expect(form).toHaveAttribute('aria-busy', 'true');
  fireEvent.submit(form);
  expect(props.onSubmit).toHaveBeenCalledTimes(1);
});

test('login failures stay visible inside the form while preserving both inputs', async () => {
  const user = userEvent.setup();
  const props = createFormProps();
  props.onSubmit.mockResolvedValue({ ok: false, error: { kind: 'unauthenticated' } });
  render(
    <AuthTestProvider>
      <AuthForm mode="login" initialUsername="reader" {...props} />
    </AuthTestProvider>,
  );
  await user.type(screen.getByLabelText('Password'), 'old');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(await within(screen.getByRole('form')).findByRole('alert')).toBeVisible();
  expect(screen.getByLabelText('Username')).toHaveValue('reader');
  expect(screen.getByLabelText('Password')).toHaveValue('old');
  expect(screen.getByRole('button', { name: 'Log in' })).toBeEnabled();
});
