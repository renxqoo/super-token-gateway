import 'server-only';
import type { AuthCredentials, AuthError, AuthResult } from '../auth-contract';
import { isRecord } from '../../../lib/validation';

import {
  isValidAuthUsername,
  isValidAuthPassword,
  isValidRegistrationUsername,
  isValidRegistrationPassword,
} from '../auth-credential-validation';

type InputOperation = 'login' | 'register';

function invalid(field: NonNullable<AuthError['field']>): AuthResult<never> {
  return { ok: false, error: { kind: 'validation', field } };
}

function readCredentials(
  input: Record<string, unknown>,
  operation: InputOperation,
): AuthResult<AuthCredentials> {
  const { username, password } = input;
  if (
    typeof username !== 'string' ||
    (operation === 'login'
      ? !isValidAuthUsername(username)
      : !isValidRegistrationUsername(username))
  )
    return invalid('username');
  if (
    typeof password !== 'string' ||
    (operation === 'login'
      ? !isValidAuthPassword(password)
      : !isValidRegistrationPassword(password))
  )
    return invalid('password');
  return {
    ok: true,
    data: {
      username,
      password,
      ...(typeof input.turnstileToken === 'string' ? { turnstileToken: input.turnstileToken } : {}),
    },
  };
}

export function validateAuthInput(
  input: unknown,
  operation: InputOperation,
): AuthResult<AuthCredentials> {
  return isRecord(input) ? readCredentials(input, operation) : invalid('username');
}
