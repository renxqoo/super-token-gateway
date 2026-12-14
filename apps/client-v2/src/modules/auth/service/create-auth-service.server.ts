import 'server-only';
import { isIP } from 'node:net';
import type {
  AuthCredentials,
  AuthError,
  AuthResult,
  AuthSession,
  AuthSnapshot,
} from '../auth-contract';
import type {
  AuthService,
  AuthServiceOptions,
  AuthConfiguration,
  AuthCookieJar,
  AuthSessionCookie,
  AuthenticatedAccess,
  AuthConfig,
} from './auth-server-types';
import type { AuthApi } from './create-auth-api.server';
import type { AuthTokenBundle } from './parse-auth-bundle.server';
import { createAuthApi } from './create-auth-api.server';
import { createSessionCookie } from './create-session-cookie.server';
import { validateAuthInput } from './validate-auth-input.server';
import { verifyTurnstile } from './verify-turnstile.server';
import { requestLanguage } from '../../../lib/request-language.server';
import { isRecord } from '../../../lib/validation';
import type { PasswordChangeResult } from '../account-profile-contract';
import { validatePasswordChange } from './validate-password-change.server';
import { createGitHubLoginService } from './github-login.server';
import { createUnavailableAuthService } from './unavailable-auth-service.server';
import { createRegistrationOperations } from './registration.server';

interface AuthRuntime {
  api: AuthApi;
  cookie: AuthSessionCookie;
  config: AuthConfig;
  clock: () => number;
  origin?: string;
  locale?: string;
  verify: (token: unknown, action: 'login' | 'register') => Promise<AuthResult<null>>;
}

function resolveClientIp(firstHop: string | undefined): string | null {
  if (firstHop && firstHop.length <= 45 && !firstHop.includes('%') && isIP(firstHop)) {
    return firstHop;
  }
  return process.env.NODE_ENV !== 'production' ? '127.0.0.1' : null;
}

export function createAuthService(
  configuration: AuthConfiguration,
  options: AuthServiceOptions = {},
): AuthService {
  if (!configuration.ok)
    return createUnavailableAuthService(configuration.error, configuration.cookieName);
  const config = configuration.data;
  const rawClientIp = options.requestHeaders?.get(config.clientIpHeader)?.trim();
  const firstHop = rawClientIp?.split(',')[0]?.trim();
  const clientIp = resolveClientIp(firstHop);
  if (!clientIp) return createUnavailableAuthService({ kind: 'configuration' }, config.cookieName);
  const clock = options.clock ?? Date.now;
  const origin = readHeader(options, 'origin');
  const locale = options.requestHeaders ? requestLanguage(options.requestHeaders) : undefined;
  const api = createAuthApi(
    {
      upstreamUrl: config.upstreamUrl,
      origin,
      userAgent: readHeader(options, 'user-agent'),
      referer: readHeader(options, 'referer'),
      timeoutMs: config.timeoutMs,
      clientIp,
      locale,
    },
    { fetch: options.fetch, clock },
  );
  const runtime = {
    api,
    cookie: createSessionCookie(config, clock),
    config,
    clock,
    origin,
    locale,
    verify: (token: unknown, action: 'login' | 'register') =>
      verifyTurnstile(
        config,
        { token, action, clientIp, locale },
        options.fetch ?? globalThis.fetch,
      ),
  };
  return bindAuthService(runtime);
}

function bindSelfService(runtime: AuthRuntime) {
  const { api } = runtime;
  return {
    updateProfile: async (owner: unknown, displayName: string, jar: AuthCookieJar) => {
      const session = await readOwnedSession(runtime, jar, { owner });
      if (!session.ok) return session;
      const updated = await api.updateProfile(session.data, displayName);
      if (!updated.ok) return updated;
      await runtime.cookie.write(jar, { ...session.data, user: updated.data });
      return updated;
    },
    listSessions: async (jar: AuthCookieJar) => {
      const session = await readSessionBundle(runtime, jar, false);
      return session.ok ? api.listSessions(session.data) : session;
    },
    revokeSession: async (owner: unknown, sessionId: string, jar: AuthCookieJar) => {
      const session = await readOwnedSession(runtime, jar, { owner });
      return session.ok ? api.revokeSession(session.data, sessionId) : session;
    },
    requestPasswordReset: (email: string, turnstileToken?: string) =>
      api.requestPasswordReset(email, turnstileToken),
    confirmPasswordReset: (input: { email: string; code: string; newPassword: string }) =>
      api.confirmPasswordReset(input),
    previewUserInvitation: async (invitationToken: string) => {
      const result = await api.previewUserInvitation(invitationToken);
      if (!result.ok) return result;
      return isRecord(result.data.data)
        ? { ok: true as const, data: result.data.data }
        : { ok: false as const, error: { kind: 'invalid-response' as const } };
    },
    acceptUserInvitation: async (
      input: { invitationToken: string; email: string; displayName: string; password: string },
      jar: AuthCookieJar,
    ) => {
      const bundle = await api.acceptUserInvitation(input);
      return bundle.ok ? finishAuthLogin(runtime, bundle.data, jar) : bundle;
    },
  };
}

function bindAuthService(runtime: AuthRuntime): AuthService {
  const { api, config } = runtime;
  const github = createGitHubLoginService({
    api,
    config,
    clock: runtime.clock,
    accept: (bundle, jar) => finishAuthLogin(runtime, bundle, jar),
    session: (jar, allowRefresh) => readSessionBundle(runtime, jar, allowRefresh),
    rotate: (result, jar) => applyPasswordRotation(runtime, result, jar),
  });
  return {
    github,
    getStatus: (signal) => getAuthStatus(api, config, signal),
    authenticate: (jar) => authenticate(runtime, jar),
    getSnapshot: (jar) => getAuthSnapshot(runtime, jar),
    getAccountProfile: async (jar) => {
      const session = await readSessionBundle(runtime, jar, false);
      return session.ok ? api.getAccountProfile(session.data) : session;
    },
    ...bindSelfService(runtime),
    beginPasswordPasskey: async (owner, jar) => {
      const session = await readOwnedSession(runtime, jar, { owner, allowRefresh: false });
      return session.ok ? api.beginPasswordPasskey() : session;
    },
    changePassword: (owner, input, jar) => changePassword(runtime, jar, { owner, input }),
    restore: (jar) => restoreAuthSession(runtime, jar),
    logout: async (jar) => {
      const result = await logoutAuthSession(runtime, jar);
      if (result.ok) github.clear(jar);
      return result;
    },
    login: (input, jar) => loginAuthUser(runtime, input, jar),
    ...createRegistrationOperations(api, runtime.verify),
  };
}

async function getAuthStatus(api: AuthApi, config: AuthConfig, signal?: AbortSignal) {
  const status = await api.getStatus(signal);
  if (!status.ok) return status;
  return {
    ok: true as const,
    data: {
      ...status.data,
      ...(!status.data.turnstile && config.turnstile
        ? { turnstile: { siteKey: config.turnstile.siteKey } }
        : {}),
    },
  };
}

async function readCurrentSession(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
  allowRefresh = true,
): Promise<AuthResult<AuthTokenBundle>> {
  const session = await readSessionBundle(runtime, jar, allowRefresh);
  if (!session.ok) return session;
  const verified = await verifySessionUser(runtime, session.data);
  if (verified.ok || !isExpiredAccess(verified.error) || !allowRefresh) return verified;
  if (session.data.sessionExpiresAt <= runtime.clock())
    return { ok: false, error: { kind: 'unauthenticated' } };
  if (session.renewed) return { ok: false, error: { kind: 'network' } };
  const renewed = await renewSession(runtime, jar, session.data);
  if (!renewed.ok) return renewed;
  const confirmed = await verifySessionUser(runtime, renewed.data);
  return !confirmed.ok && isExpiredAccess(confirmed.error)
    ? { ok: false, error: { kind: 'network' } }
    : confirmed;
}

async function verifySessionUser(runtime: AuthRuntime, session: AuthTokenBundle) {
  const self = await runtime.api.getUser(session);
  return self.ok ? { ok: true as const, data: { ...session, user: self.data } } : self;
}

function isExpiredAccess(error: AuthError) {
  return error.upstreamCode === 'AUTH_TOKEN_EXPIRED';
}

async function readSessionBundle(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
  allowRefresh = true,
): Promise<AuthResult<AuthTokenBundle> & { renewed?: boolean }> {
  const current = await runtime.cookie.read(jar);
  if (!current.ok) return current;
  if (!current.data) return { ok: false, error: { kind: 'unauthenticated' } };
  if (current.data.user.issuer !== runtime.config.upstreamUrl)
    return { ok: false, error: { kind: 'session-changed' } };
  if (current.data.accessExpiresAt > runtime.clock()) return { ok: true, data: current.data };
  if (!allowRefresh) return { ok: false, error: { kind: 'unauthenticated' } };
  return renewSession(runtime, jar, current.data);
}

async function renewSession(runtime: AuthRuntime, jar: AuthCookieJar, session: AuthTokenBundle) {
  const refreshed = await runtime.api.refresh(session);
  if (!refreshed.ok) return refreshed;
  const renewed = {
    ...refreshed.data,
    user: { ...refreshed.data.user, issuer: session.user.issuer },
  };
  const saved = await runtime.cookie.renew(jar, renewed);
  return saved.ok ? { ok: true as const, data: renewed, renewed: true } : saved;
}

async function readOwnedSession(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
  { owner, allowRefresh = true }: { owner: unknown; allowRefresh?: boolean },
) {
  const session = await readCurrentSession(runtime, jar, allowRefresh);
  if (!session.ok) return session;
  const { user } = session.data;
  return isRecord(owner) && owner.id === user.id && owner.issuer === user.issuer
    ? session
    : { ok: false as const, error: { kind: 'session-changed' as const } };
}

async function changePassword(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
  { owner, input }: { owner: unknown; input: unknown },
): Promise<AuthResult<PasswordChangeResult>> {
  const validated = validatePasswordChange(input);
  if (!validated) return { ok: false, error: { kind: 'validation' } };
  const session = await readOwnedSession(runtime, jar, { owner });
  if (!session.ok) return session;
  const result = await runtime.api.changePassword(session.data, validated);
  if (!result.ok) return result;

  return applyPasswordRotation(runtime, result.data, jar);
}

async function applyPasswordRotation(
  runtime: AuthRuntime,
  {
    session: rotated,
    notificationWarning,
  }: { session: AuthTokenBundle | null; notificationWarning: boolean },
  jar: AuthCookieJar,
): Promise<AuthResult<PasswordChangeResult>> {
  if (rotated && (await runtime.cookie.write(jar, rotated)).ok)
    return { ok: true, data: { session: publicAuthSession(rotated), notificationWarning } };
  await runtime.cookie.clear(jar);
  return { ok: true, data: { session: null, notificationWarning } };
}

async function authenticate(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
): Promise<AuthResult<AuthenticatedAccess>> {
  const session = await readCurrentSession(runtime, jar);
  if (!session.ok) return session;
  return {
    ok: true,
    data: {
      accessToken: session.data.accessToken,
      user: session.data.user,
      upstreamUrl: runtime.config.upstreamUrl,
      timeoutMs: runtime.config.timeoutMs,
      origin: runtime.origin,
      locale: runtime.locale,
    },
  };
}

async function getAuthSnapshot(runtime: AuthRuntime, jar: AuthCookieJar): Promise<AuthSnapshot> {
  const sealed = await runtime.cookie.read(jar);
  if (sealed.ok && sealed.data && sealed.data.accessExpiresAt <= runtime.clock())
    return { status: 'restoring' };
  const result = await readCurrentSession(runtime, jar, false);
  if (result.ok) return { status: 'authenticated', session: publicAuthSession(result.data) };
  if (isExpiredAccess(result.error)) return { status: 'restoring' };
  if (result.error.kind === 'unauthenticated' || result.error.kind === 'session-changed')
    return { status: 'anonymous' };
  return { status: 'unavailable', error: result.error };
}

async function loginAuthUser(
  runtime: AuthRuntime,
  input: AuthCredentials,
  jar: AuthCookieJar,
): Promise<AuthResult<AuthSession>> {
  const status = await runtime.api.getStatus();
  if (!status.ok) return status;
  if (!status.data.passwordLoginEnabled) return { ok: false, error: { kind: 'unsupported' } };
  const fields = validateAuthInput(input, 'login');
  if (!fields.ok) return fields;
  const verification = await runtime.verify(fields.data.turnstileToken, 'login');
  if (!verification.ok) return verification;
  const bundle = await runtime.api.login(fields.data);
  return bundle.ok ? finishAuthLogin(runtime, bundle.data, jar) : bundle;
}

async function finishAuthLogin(runtime: AuthRuntime, bundle: AuthTokenBundle, jar: AuthCookieJar) {
  const self = await runtime.api.getUser(bundle);
  if (!self.ok) return self;
  const verified = { ...bundle, user: self.data };
  const saved = await runtime.cookie.write(jar, verified);
  return saved.ok ? { ok: true as const, data: publicAuthSession(verified) } : saved;
}

async function restoreAuthSession(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
): Promise<AuthResult<AuthSession | null>> {
  if (jar.getAll(runtime.config.cookieName).length === 0) return { ok: true, data: null };
  const result = await readCurrentSession(runtime, jar);
  if (result.ok && result.data.sessionExpiresAt > runtime.clock())
    return { ok: true, data: publicAuthSession(result.data) };
  if (
    result.ok ||
    result.error.kind === 'unauthenticated' ||
    result.error.kind === 'session-changed'
  ) {
    await runtime.cookie.clear(jar);
    return { ok: true, data: null };
  }
  return result;
}

async function logoutAuthSession(
  runtime: AuthRuntime,
  jar: AuthCookieJar,
): Promise<AuthResult<null>> {
  if (jar.getAll(runtime.config.cookieName).length === 0) return { ok: true, data: null };
  const current = await runtime.cookie.read(jar);
  if (current.ok && current.data) {
    const result = await runtime.api.logout(current.data);
    if (!result.ok && result.error.kind !== 'unauthenticated') return result;
  }
  await runtime.cookie.clear(jar);
  return { ok: true, data: null };
}

function publicAuthSession(session: AuthTokenBundle): AuthSession {
  return {
    user: session.user,
    accessExpiresAt: session.accessExpiresAt,
    sessionExpiresAt: session.sessionExpiresAt,
  };
}

function readHeader(options: AuthServiceOptions, name: string): string | undefined {
  return options.requestHeaders?.get(name) ?? undefined;
}
