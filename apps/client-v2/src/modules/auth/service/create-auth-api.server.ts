import 'server-only';
import type {
  AuthCredentials,
  AuthRegistrationInput,
  AuthResult,
  AuthSiteStatus,
  AuthUser,
  OAuthProviderId,
  OAuthProviderSummary,
} from '../auth-contract';
import { registrationOutcome } from '../auth-contract';
import { isRecord } from '../../../lib/validation';
import { createAccountSecurityApi, readBoundAuthUser } from './account-security-api.server';
import {
  createAuthRequest,
  type AuthRequest,
  type AuthRequestConfig,
} from './create-auth-request.server';
import { parseAuthBundle, type AuthTokenBundle } from './parse-auth-bundle.server';

interface AuthApiOptions {
  fetch?: typeof globalThis.fetch;
  clock?: () => number;
}

export function createAuthApi(config: AuthRequestConfig, options: AuthApiOptions = {}) {
  const clock = options.clock ?? Date.now;
  const request = createAuthRequest(config, options.fetch ?? globalThis.fetch, clock);
  return {
    ...createAccountSecurityApi(request, config.upstreamUrl, clock),
    getStatus: (signal?: AbortSignal) => getStatus(request, signal),
    ...createOAuthApi(request, config, { ...options, clock }),
    login: async (input: AuthCredentials) => {
      const result = await request({
        endpoint: 'login',
        body: {
          email: input.username.trim(),
          password: input.password,
          ...(input.turnstileToken ? { turnstile_token: input.turnstileToken } : {}),
        },
      });
      return result.ok ? parseAuthBundle(result.data, clock()) : result;
    },
    ...createRegistrationApi(request),
    ...createSelfServiceApi(request, clock),
    refresh: async (session: AuthTokenBundle): Promise<AuthResult<AuthTokenBundle>> => {
      const result = await request({
        endpoint: 'refresh',
        body: { refresh_token: session.refreshToken },
      });
      if (!result.ok) return result;
      const parsed = parseAuthBundle(result.data, clock());
      if (!parsed.ok) return parsed;
      return parsed.data.user.id === session.user.id
        ? parsed
        : { ok: false, error: { kind: 'session-changed' } };
    },
    getUser: (session: AuthTokenBundle) => getUser(request, session, config.upstreamUrl),
    logout: async (session: AuthTokenBundle): Promise<AuthResult<null>> => {
      const result = await request({ endpoint: 'logout', session });
      return result.ok ? { ok: true, data: null } : result;
    },
  };
}

export type AuthApi = ReturnType<typeof createAuthApi>;

function parseOAuthProviderList(raw: unknown): OAuthProviderSummary[] {
  if (!Array.isArray(raw)) return [];
  const providers: OAuthProviderSummary[] = [];
  for (const item of raw) {
    if (!isRecord(item) || (item.id !== 'github' && item.id !== 'google')) continue;
    if (item.enabled === false) continue;
    const fallbackName = item.id === 'github' ? 'GitHub' : 'Google';
    providers.push({
      id: item.id,
      displayName: typeof item.display_name === 'string' ? item.display_name : fallbackName,
      allowSignUp: item.allow_sign_up !== false,
    });
  }
  return providers;
}

function parseTurnstileConfig(auth: Record<string, unknown> | null) {
  const ts = isRecord(auth?.turnstile) ? auth.turnstile : null;
  const siteKey = ts?.enabled === true && typeof ts.site_key === 'string' ? ts.site_key.trim() : '';
  if (!siteKey) return null;
  return {
    siteKey,
    protectLogin: ts?.protect_login !== false,
    protectRegister: ts?.protect_register !== false,
    protectPasswordReset: ts?.protect_password_reset !== false,
  };
}

function buildSiteStatus(value: Record<string, unknown>): AuthSiteStatus {
  const auth = isRecord(value.auth) ? value.auth : null;
  const mode =
    typeof auth?.public_registration_mode === 'string'
      ? auth.public_registration_mode
      : 'invite_only';
  const publicOpen = mode === 'open' || mode === 'email_verified';
  const oauthProviders = parseOAuthProviderList(auth?.oauth_providers);
  const turnstile = parseTurnstileConfig(auth);
  return {
    registerEnabled: publicOpen || value.registration_enabled === true,
    passwordRegisterEnabled: publicOpen,
    emailVerificationRequired:
      mode === 'email_verified' || auth?.email_verification_required === true,
    passwordLoginEnabled: auth?.password_login_enabled !== false,
    passwordResetEnabled: auth?.password_reset_enabled === true,
    oauthProviders,
    ...(oauthProviders.some((p) => p.id === 'github') ? { githubLoginEnabled: true } : {}),
    ...(oauthProviders.some((p) => p.id === 'google') ? { googleLoginEnabled: true } : {}),
    ...(typeof value.gateway_public_url === 'string'
      ? { gatewayPublicUrl: value.gateway_public_url }
      : {}),
    ...(turnstile ? { turnstile } : {}),
  };
}

async function getStatus(
  request: AuthRequest,
  signal?: AbortSignal,
): Promise<AuthResult<AuthSiteStatus>> {
  const result = await request({ endpoint: 'status', signal });
  if (!result.ok) return result;
  return isRecord(result.data.data)
    ? { ok: true, data: buildSiteStatus(result.data.data) }
    : { ok: false, error: { kind: 'invalid-response' } };
}

async function getUser(
  request: AuthRequest,
  session: AuthTokenBundle,
  issuer: string,
): Promise<AuthResult<AuthUser>> {
  const result = await request({ endpoint: 'self', session });
  if (!result.ok) return result;
  return readBoundAuthUser(result.data.data, session, issuer);
}

function completeOAuthRequest(
  config: AuthRequestConfig,
  options: AuthApiOptions & { clock: () => number },
  provider: OAuthProviderId,
) {
  return (input: {
    body: { state: string; code: string; redirect_uri: string };
    origin: string;
    session?: AuthTokenBundle;
  }) =>
    createAuthRequest(
      { ...config, origin: input.origin, referer: undefined },
      options.fetch ?? globalThis.fetch,
      options.clock,
    )({
      endpoint: provider === 'github' ? 'github-callback' : 'google-callback',
      body: input.body,
      session: input.session,
    });
}

async function unbindOAuthRequest(
  request: AuthRequest,
  provider: OAuthProviderId,
  session: AuthTokenBundle,
): Promise<AuthResult<null>> {
  const result = await request({
    endpoint: provider === 'github' ? 'github-unbind' : 'google-unbind',
    session,
  });
  return result.ok ? { ok: true, data: null } : result;
}

const unsupportedPromise = () =>
  Promise.resolve({ ok: false as const, error: { kind: 'unsupported' as const } });

function createOAuthApi(
  request: AuthRequest,
  config: AuthRequestConfig,
  options: AuthApiOptions & { clock: () => number },
) {
  return {
    startOAuth: (
      provider: OAuthProviderId,
      input: { redirectUri: string; intent?: 'login' | 'bind'; session?: AuthTokenBundle },
    ) =>
      request({
        endpoint: provider === 'github' ? 'github-start' : 'google-start',
        body: { intent: input.intent ?? 'login', redirect_uri: input.redirectUri },
        session: input.session,
      }),
    completeOAuth: (
      provider: OAuthProviderId,
      input: {
        body: { state: string; code: string; redirect_uri: string };
        origin: string;
        session?: AuthTokenBundle;
      },
    ) => completeOAuthRequest(config, options, provider)(input),
    unbindOAuth: (provider: OAuthProviderId, session: AuthTokenBundle) =>
      unbindOAuthRequest(request, provider, session),
    startGitHub: (
      redirectUri: string,
      account?: { intent: 'bind' | 'verify'; session: AuthTokenBundle },
    ) =>
      request({
        endpoint: 'github-start',
        body: { intent: account?.intent === 'bind' ? 'bind' : 'login', redirect_uri: redirectUri },
        session: account?.session,
      }),
    completeGitHub: (
      body: { state: string; code: string; redirect_uri: string },
      origin: string,
      session?: AuthTokenBundle,
    ) => completeOAuthRequest(config, options, 'github')({ body, origin, session }),
    beginLoginPasskey: unsupportedPromise,
    verifyLogin: unsupportedPromise,
  };
}

function createRegistrationApi(request: AuthRequest) {
  return {
    register: async (input: AuthRegistrationInput): Promise<AuthResult<null>> => {
      const rawUser = input.username.trim();
      const rawEmail = input.emailVerification?.email?.trim() ?? '';
      const fallbackEmail = rawUser.includes('@') ? rawUser : '';
      const email = rawEmail || fallbackEmail;
      if (!email) {
        return {
          ok: false,
          error: {
            kind: 'validation',
            field: 'email',
            message: 'A valid email address is required',
          },
        };
      }
      const displayName = rawUser.includes('@') ? rawUser.split('@')[0] || rawUser : rawUser;
      const username =
        !rawUser.includes('@') && /^[A-Za-z0-9_.-]{2,40}$/.test(rawUser) ? rawUser : undefined;
      const result = await request({
        endpoint: 'register',
        body: {
          email,
          password: input.password,
          display_name: displayName,
          ...(username ? { username } : {}),
          ...(input.emailVerification ? { email_code: input.emailVerification.code } : {}),
          ...(input.turnstileToken ? { turnstile_token: input.turnstileToken } : {}),
        },
      });
      return registrationWriteResult(result, registrationOutcome.accountUnknown);
    },
    sendRegistrationCode: async (
      email: string,
      signal?: AbortSignal,
      turnstileToken?: string,
    ): Promise<AuthResult<null>> => {
      const result = await request({
        endpoint: 'registration-email-code',
        body: {
          email: email.trim(),
          ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
        signal,
      });
      return registrationWriteResult(result, registrationOutcome.sendUnknown);
    },
  };
}

async function acceptInvitationRequest(
  request: AuthRequest,
  clock: () => number,
  input: { invitationToken: string; email: string; displayName: string; password: string },
): Promise<AuthResult<AuthTokenBundle>> {
  const res = await request({
    endpoint: 'user-invitation-accept',
    body: {
      invitation_token: input.invitationToken,
      email: input.email.trim(),
      display_name: input.displayName.trim(),
      password: input.password,
    },
  });
  return res.ok ? parseAuthBundle(res.data, clock()) : res;
}

function createSelfServiceApi(request: AuthRequest, clock: () => number) {
  return {
    requestPasswordReset: async (
      email: string,
      turnstileToken?: string,
    ): Promise<AuthResult<null>> => {
      const res = await request({
        endpoint: 'password-reset-request',
        body: {
          email: email.trim(),
          ...(turnstileToken ? { turnstile_token: turnstileToken } : {}),
        },
      });
      return res.ok ? { ok: true, data: null } : res;
    },
    confirmPasswordReset: async (input: {
      email: string;
      code: string;
      newPassword: string;
    }): Promise<AuthResult<null>> => {
      const res = await request({
        endpoint: 'password-reset-confirm',
        body: {
          email: input.email.trim(),
          code: input.code.trim(),
          new_password: input.newPassword,
        },
      });
      return res.ok ? { ok: true, data: null } : res;
    },
    previewUserInvitation: (invitationToken: string) =>
      request({ endpoint: 'user-invitation-preview', body: { invitation_token: invitationToken } }),
    acceptUserInvitation: (input: {
      invitationToken: string;
      email: string;
      displayName: string;
      password: string;
    }) => acceptInvitationRequest(request, clock, input),
  };
}

function registrationWriteResult(
  result: Awaited<ReturnType<AuthRequest>>,
  code: typeof registrationOutcome.accountUnknown | typeof registrationOutcome.sendUnknown,
): AuthResult<null> {
  if (result.ok) return { ok: true, data: null };
  const { kind } = result.error;
  if (kind === 'network' || kind === 'timeout' || kind === 'invalid-response' || kind === 'aborted')
    return { ok: false, error: { ...result.error, upstreamCode: code } };
  return result;
}
