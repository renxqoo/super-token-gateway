import type { GitHubVerificationMethod } from '../github-login-contract';
import type {
  AuthCredentials,
  AuthRegistrationInput,
  AuthUser,
  AuthResult,
  AuthSession,
  AuthSiteStatus,
  AuthSnapshot,
  OAuthProviderId,
} from '../auth-contract';
import type { ActiveSessionSummary } from './account-security-api.server';
import type { AuthRequestConfig } from './create-auth-request.server';
import type { AuthTokenBundle } from './parse-auth-bundle.server';
import type {
  AccountProfile,
  PasswordChangeResult,
  PasswordPasskeyChallenge,
} from '../account-profile-contract';

export interface AuthCookieOptions {
  httpOnly: boolean;
  secure: boolean;
  sameSite: 'lax';
  path: '/';
  maxAge: number;
  expires: Date;
}

export interface AuthCookieJar {
  getAll(name: string): { name: string; value: string }[];
  set(name: string, value: string, options: AuthCookieOptions): void;
}

export interface AuthConfig extends Pick<AuthRequestConfig, 'upstreamUrl' | 'timeoutMs'> {
  appOrigin: string;
  cookieName: string;
  secure: boolean;
  clientIpHeader: string;
  keys: readonly { id: string; bytes: Uint8Array }[];
  turnstile?: { siteKey: string; secretKey: string };
}

export type AuthConfiguration =
  | { ok: true; data: AuthConfig }
  | {
      ok: false;
      error: { kind: 'configuration' };
      cookieName: string;
      invalidFields: readonly string[];
    };

export interface AuthServiceOptions {
  fetch?: typeof globalThis.fetch;
  clock?: () => number;
  requestHeaders?: Pick<Headers, 'get'>;
}

export interface AuthenticatedAccess {
  accessToken: string;
  origin?: string;
  locale?: string;
  user: AuthUser;
  upstreamUrl: string;
  timeoutMs: number;
}

export interface GitHubLoginService {
  start(
    jar: AuthCookieJar,
    locale: unknown,
    next: unknown,
    provider?: OAuthProviderId,
  ): Promise<string>;
  startAccount(
    jar: AuthCookieJar,
    input: { owner: unknown; locale: unknown; request: unknown; provider?: OAuthProviderId },
  ): Promise<AuthResult<string>>;
  unbindAccount(
    jar: AuthCookieJar,
    owner: unknown,
    provider: OAuthProviderId,
  ): Promise<AuthResult<null>>;
  beginBindPasskey(
    jar: AuthCookieJar,
    owner: unknown,
  ): Promise<AuthResult<PasswordPasskeyChallenge>>;
  hasPasswordProof(jar: AuthCookieJar): Promise<boolean>;
  setPassword(
    jar: AuthCookieJar,
    input: { owner: unknown; password: unknown },
  ): Promise<AuthResult<PasswordChangeResult>>;
  clear(jar: AuthCookieJar): void;
  stage(jar: AuthCookieJar, query: URLSearchParams, provider?: OAuthProviderId): Promise<string>;
  finish(jar: AuthCookieJar, receipt: unknown): Promise<AuthResult<string>>;
  readChallenge(jar: AuthCookieJar): Promise<GitHubVerificationMethod[]>;
  beginPasskey(jar: AuthCookieJar): Promise<AuthResult<PublicKeyCredentialRequestOptionsJSON>>;
  verify(jar: AuthCookieJar, input: unknown): Promise<AuthResult<string>>;
}

export interface AuthService {
  github: GitHubLoginService;
  authenticate(jar: AuthCookieJar): Promise<AuthResult<AuthenticatedAccess>>;
  getStatus(signal?: AbortSignal): Promise<AuthResult<AuthSiteStatus>>;
  getSnapshot(jar: AuthCookieJar): Promise<AuthSnapshot>;
  getAccountProfile(
    jar: AuthCookieJar,
    githubEnabled?: boolean,
  ): Promise<AuthResult<AccountProfile>>;
  updateProfile(
    owner: unknown,
    displayName: string,
    jar: AuthCookieJar,
  ): Promise<AuthResult<AuthUser>>;
  listSessions(jar: AuthCookieJar): Promise<AuthResult<ActiveSessionSummary[]>>;
  revokeSession(owner: unknown, sessionId: string, jar: AuthCookieJar): Promise<AuthResult<null>>;
  requestPasswordReset(email: string, turnstileToken?: string): Promise<AuthResult<null>>;
  confirmPasswordReset(input: {
    email: string;
    code: string;
    newPassword: string;
  }): Promise<AuthResult<null>>;
  previewUserInvitation(invitationToken: string): Promise<AuthResult<Record<string, unknown>>>;
  acceptUserInvitation(
    input: {
      invitationToken: string;
      email: string;
      displayName: string;
      password: string;
    },
    jar: AuthCookieJar,
  ): Promise<AuthResult<AuthSession>>;
  beginPasswordPasskey(
    owner: unknown,
    jar: AuthCookieJar,
  ): Promise<AuthResult<PasswordPasskeyChallenge>>;
  changePassword(
    owner: unknown,
    input: unknown,
    jar: AuthCookieJar,
  ): Promise<AuthResult<PasswordChangeResult>>;
  login(input: AuthCredentials, jar: AuthCookieJar): Promise<AuthResult<AuthSession>>;
  register(input: AuthRegistrationInput): Promise<AuthResult<null>>;
  sendRegistrationCode(email: unknown, signal?: AbortSignal): Promise<AuthResult<null>>;
  restore(jar: AuthCookieJar): Promise<AuthResult<AuthSession | null>>;
  logout(jar: AuthCookieJar): Promise<AuthResult<null>>;
}

export interface AuthSessionCookie {
  read(jar: AuthCookieJar): Promise<AuthResult<AuthTokenBundle | null>>;
  write(jar: AuthCookieJar, session: AuthTokenBundle): Promise<AuthResult<null>>;
  renew(jar: AuthCookieJar, session: AuthTokenBundle): Promise<AuthResult<null>>;
  clear(jar: AuthCookieJar): Promise<void>;
}
