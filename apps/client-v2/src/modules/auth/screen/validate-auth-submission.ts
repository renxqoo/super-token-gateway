import { passwordRegistrationEnabled } from '../registration-policy';
import type { AuthMode, AuthResult, AuthSiteStatus } from '..';

export function validateAuthSubmission(
  mode: AuthMode,
  status: AuthSiteStatus,
  turnstileToken?: string,
): AuthResult<null> {
  const enabled =
    mode === 'login' ? status.passwordLoginEnabled : passwordRegistrationEnabled(status);
  if (!enabled) return { ok: false, error: { kind: 'unsupported' } };
  if (status.turnstile && !turnstileToken)
    return { ok: false, error: { kind: 'validation', field: 'turnstile' } };
  return { ok: true, data: null };
}
