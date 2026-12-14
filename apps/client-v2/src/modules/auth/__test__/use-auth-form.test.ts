import { act, renderHook } from '@testing-library/react';
import { expect, test } from 'vitest';
import { useAuthForm } from '../use-auth-form';
import { createFormProps } from './auth-ui-test-fixtures';

test('successful submission clears the password and keeps the form locked until navigation', async () => {
  const props = createFormProps();
  const form = renderHook(() => useAuthForm({ ...props, mode: 'register' }));
  act(() => {
    form.result.current.setUsername('aster');
    form.result.current.setPassword(' secret-password ');
  });
  expect(form.result.current.submitDisabled).toBe(false);
  await act(() => form.result.current.submit());
  expect(props.onSubmit).toHaveBeenCalledExactlyOnceWith({
    username: 'aster',
    password: ' secret-password ',
  });
  expect(form.result.current.username).toBe('aster');
  expect(form.result.current.password).toBe('');
  expect(form.result.current.pending).toBe(true);
  expect(form.result.current.fieldsDisabled).toBe(true);
  expect(form.result.current.submitDisabled).toBe(true);
  await act(() => form.result.current.submit());
  expect(props.onSubmit).toHaveBeenCalledOnce();
});
