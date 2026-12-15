import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, test } from 'vitest';
import { AuthForm } from '../auth-form';
import { AuthTestProvider } from './auth-test-provider';
import { createFormProps } from './auth-ui-test-fixtures';

for (const mode of ['login', 'register'] as const) {
  test(`${mode} client validation leaves the button available for a corrected retry`, async () => {
    const user = userEvent.setup();
    const props = createFormProps();
    render(
      <AuthTestProvider>
        <AuthForm mode={mode} initialUsername="reader" {...props} />
      </AuthTestProvider>,
    );
    const submit = mode === 'login' ? 'Log in' : 'Create account';
    await user.click(screen.getByRole('button', { name: submit }));
    expect(await screen.findByRole('alert')).toBeVisible();
    expect(props.onSubmit).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: submit })).toBeEnabled();
    expect(screen.getByRole('form')).toHaveAttribute('aria-busy', 'false');
    await user.type(screen.getByLabelText('Password'), 'abc12345');
    await user.click(screen.getByRole('button', { name: submit }));
    expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({
      username: 'reader',
      password: 'abc12345',
    });
    expect(screen.getByRole('form')).toHaveAttribute('aria-busy', 'true');
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  test.each(['business', 'validation', 'network'] as const)(
    `${mode} restores submission after %s failure and allows a successful retry`,
    async (failure) => {
      const user = userEvent.setup();
      const props = createFormProps();
      if (failure === 'network') props.onSubmit.mockRejectedValueOnce(new Error('Disconnected'));
      else
        props.onSubmit.mockResolvedValueOnce({
          ok: false,
          error:
            failure === 'validation'
              ? { kind: 'validation', field: 'password' }
              : { kind: 'business', message: 'Please retry.' },
        });
      render(
        <AuthTestProvider>
          <AuthForm mode={mode} initialUsername="reader" {...props} />
        </AuthTestProvider>,
      );
      const submit = mode === 'login' ? 'Log in' : 'Create account';
      const pending = mode === 'login' ? 'Logging in…' : 'Creating account…';
      const form = screen.getByRole('form');
      const password = screen.getByLabelText('Password');
      await user.type(password, 'abc12345');
      await user.click(screen.getByRole('button', { name: submit }));
      expect(await within(form).findByRole('alert')).toBeVisible();
      expect(form).toHaveAttribute('aria-busy', 'false');
      expect(screen.getByRole('button', { name: submit })).toBeEnabled();
      expect(screen.getByLabelText('Username')).toHaveValue('reader');
      expect(password).toBeEnabled();
      expect(password).toHaveValue('abc12345');
      if (failure === 'validation') await user.type(password, 'x');
      await user.click(screen.getByRole('button', { name: submit }));
      await waitFor(() => expect(password).toHaveValue(''));
      expect(props.onSubmit).toHaveBeenCalledTimes(2);
      expect(props.onSubmit).toHaveBeenLastCalledWith({
        username: 'reader',
        password: failure === 'validation' ? 'abc12345x' : 'abc12345',
      });
      expect(within(form).queryByRole('alert')).not.toBeInTheDocument();
      expect(form).toHaveAttribute('aria-busy', 'true');
      expect(screen.getByRole('button', { name: pending })).toBeDisabled();
    },
  );
}
