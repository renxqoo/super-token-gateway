import type { PaymentPreviewLimits } from '../../lib/payment-preview-limits';

export type AuthErrorKind =
  | 'validation'
  | 'business'
  | 'unauthenticated'
  | 'forbidden'
  | 'rate-limited'
  | 'timeout'
  | 'network'
  | 'invalid-response'
  | 'configuration'
  | 'verification-required'
  | 'session-changed'
  | 'unsupported'
  | 'aborted';

export interface AuthError {
  kind: AuthErrorKind;
  upstreamCode?: string;
  previewAmountLimits?: PaymentPreviewLimits;
  httpStatus?: number;
  message?: string;
  retryAfterSeconds?: number;
  field?: 'username' | 'password' | 'turnstile' | 'email' | 'verificationCode';
}

export const registrationOutcome = {
  sendNotStarted: 'registration_send_not_started',
  sendUnknown: 'registration_delivery_unknown',
  accountUnknown: 'registration_result_unknown',
} as const;

export type AuthResult<T> = { ok: true; data: T } | { ok: false; error: AuthError };

export interface AuthUser {
  issuer?: string;
  id: string;
  username: string;
  displayName: string;
  email?: string;
}

export interface AuthSession {
  user: AuthUser;
  accessExpiresAt: number;
  sessionExpiresAt: number;
}

export type AuthSnapshot =
  | { status: 'anonymous' }
  | { status: 'restoring' }
  | { status: 'authenticated'; session: AuthSession }
  | { status: 'unavailable'; error: AuthError };

export type OAuthProviderId = 'github' | 'google';

export interface OAuthProviderSummary {
  id: OAuthProviderId;
  displayName: string;
  allowSignUp: boolean;
}

export interface AuthSiteStatus {
  registerEnabled: boolean;
  passwordRegisterEnabled: boolean;
  emailVerificationRequired: boolean;
  passwordLoginEnabled: boolean;
  passwordResetEnabled?: boolean;
  githubLoginEnabled?: boolean;
  googleLoginEnabled?: boolean;
  oauthProviders?: OAuthProviderSummary[];
  gatewayPublicUrl?: string;
  turnstile?: {
    siteKey: string;
    protectLogin?: boolean;
    protectRegister?: boolean;
    protectPasswordReset?: boolean;
  };
}

export interface AuthSiteStatusSnapshot {
  result: AuthResult<AuthSiteStatus>;
  dataUpdatedAt: number;
}

export interface AuthCredentials {
  username: string;
  password: string;
  turnstileToken?: string;
}

export interface AuthRegistrationInput extends AuthCredentials {
  emailVerification?: { email: string; code: string };
}

export interface AuthClockSample {
  serverTime: number;
  receivedAt: number;
}

export interface AuthActionsPort {
  restore: (
    observeClock?: (sample: AuthClockSample) => void,
  ) => Promise<AuthResult<AuthSession | null>>;
  login: (input: AuthCredentials) => Promise<AuthResult<AuthSession>>;
  logout: () => Promise<AuthResult<null>>;
}
