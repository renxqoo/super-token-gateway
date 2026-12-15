import type { AuthError, AuthSiteStatus } from './auth-contract';

export const registrationChangedError = {
  kind: 'unsupported',
  upstreamCode: 'registration_changed',
} satisfies AuthError;

export function passwordRegistrationEnabled(status: AuthSiteStatus) {
  return status.registerEnabled && status.passwordRegisterEnabled;
}

export function registrationModeError(status: AuthSiteStatus, emailVerification: unknown) {
  return (emailVerification !== undefined) === status.emailVerificationRequired
    ? null
    : registrationChangedError;
}

export function isRegistrationCapabilityError(error: AuthError) {
  return (
    error.kind === 'unsupported' || error.upstreamCode === registrationChangedError.upstreamCode
  );
}
