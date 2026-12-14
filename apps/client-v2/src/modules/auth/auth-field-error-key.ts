import type { AuthError } from './auth-contract';
import type { AuthMode } from './auth-form';

export function getAuthFieldErrorKey(
  field: NonNullable<AuthError['field']>,
  mode: AuthMode,
  password?: string,
) {
  if (field === 'email') return 'validation.email';
  if (field === 'verificationCode') return 'validation.verificationCode';
  if (field === 'turnstile') return 'validation.turnstile';
  if (field === 'password') {
    if (password === '') return 'passwordPlaceholder';
    if (password && new TextEncoder().encode(password).length > 128)
      return 'validation.loginPassword';
    return mode === 'register' ? 'validation.registerPassword' : 'passwordPlaceholder';
  }
  return mode === 'register' ? 'validation.username' : 'validation.loginUsername';
}
