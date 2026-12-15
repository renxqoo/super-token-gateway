import type { AuthResult, AuthSession, AuthUser } from './auth-contract';

export type AccountOwner = Pick<AuthUser, 'id' | 'issuer'>;
export type PasswordVerificationMethod = 'password' | '2fa' | 'passkey';

export interface OAuthIdentitySummary {
  provider: 'github' | 'google';
  providerEmail: string | null;
  providerUsername: string | null;
  avatarUrl: string | null;
  createdAt: string;
}

export interface AccountProfile {
  user: AuthUser;
  email: string;
  hasPassword: boolean;
  verification: AuthResult<PasswordVerificationMethod[]> | null;
  oauthIdentities?: OAuthIdentitySummary[];
  enabledOAuthProviders?: Array<{ id: 'github' | 'google'; displayName: string }>;
  github?: {
    linked: boolean;
    bindingMethods: PasswordVerificationMethod[];
    canSetPassword: boolean;
  };
}

export interface PasswordPasskeyChallenge {
  flowToken: string;
  options: PublicKeyCredentialRequestOptionsJSON;
}

export type PasswordVerification =
  | { method: 'password' }
  | { method: '2fa'; code: string }
  | { method: 'passkey'; flowToken: string; credential: AuthenticationResponseJSON };

export interface PasswordChangeInput {
  currentPassword: string;
  newPassword: string;
  verification: PasswordVerification;
}

export interface PasswordChangeResult {
  session: AuthSession | null;
  notificationWarning: boolean;
}

export type GitHubAccountRequest =
  | { intent: 'bind'; currentPassword: string; verification: PasswordVerification }
  | { intent: 'verify' };
