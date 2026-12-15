import { useTranslations } from '../../lib/i18n';
import { registrationOutcome, type AuthError } from './auth-contract';
import { Icon } from '../../components/ui/icon';
import { getAuthFieldErrorKey } from './auth-field-error-key';
import type { AuthMode } from './auth-form';

export function getAuthErrorMessage(error: AuthError, fallback: string) {
  const message = error.kind === 'business' ? error.message?.trim().slice(0, 1024) : undefined;
  return message?.length ? message : fallback;
}

function getRegistrationErrorKey(error: AuthError, sendingCode = false) {
  switch (error.upstreamCode) {
    case 'registration_username_taken':
      return 'validation.usernameTaken';
    case 'registration_email_taken':
      return 'verification.emailTaken';
    case 'registration_code_invalid':
      return 'verification.codeInvalid';
    case 'registration_delivery_failed':
      return 'verification.deliveryFailed';
    case 'registration_changed':
      return 'verification.registrationChanged';
    case registrationOutcome.sendUnknown:
      return 'verification.sendUncertain';
    case registrationOutcome.accountUnknown:
      return 'verification.registrationUncertain';
  }
  if (
    sendingCode &&
    error.upstreamCode !== registrationOutcome.sendNotStarted &&
    (error.kind === 'timeout' || error.kind === 'network' || error.kind === 'invalid-response')
  )
    return 'verification.sendUncertain';
  return null;
}

export function getLocalizedAuthError(
  error: AuthError,
  {
    t,
    mode,
    password,
    sendingCode,
  }: {
    t: ReturnType<typeof useTranslations<'auth'>>;
    mode: AuthMode;
    password?: string;
    sendingCode?: boolean;
  },
) {
  const registrationKey = mode === 'register' ? getRegistrationErrorKey(error, sendingCode) : null;
  const genericKey = `errors.${error.kind}` as const;
  if (registrationKey) return t(t.has(registrationKey) ? registrationKey : genericKey);
  const key = error.field ? getAuthFieldErrorKey(error.field, mode, password) : genericKey;
  return getAuthErrorMessage(error, t(key));
}

export function AuthErrorMessage({
  error,
  mode = 'login',
  sendingCode = false,
}: {
  error: AuthError;
  mode?: AuthMode;
  sendingCode?: boolean;
}) {
  const t = useTranslations('auth');
  return (
    <div
      role="alert"
      className="flex items-start gap-2 rounded-xl border border-destructive/30 bg-destructive/10 p-3 text-sm leading-6 text-destructive [overflow-wrap:anywhere]"
    >
      <Icon name="alert-triangle" className="mt-1 [&_svg]:size-4" />
      <p>{getLocalizedAuthError(error, { t, mode, sendingCode })}</p>
    </div>
  );
}
