import 'server-only';
import { isControlFreeString, isRecord } from '../../../lib/validation';
import type { AuthResult, AuthUser } from '../auth-contract';
import type {
  AccountProfile,
  OAuthIdentitySummary,
  PasswordChangeInput,
  PasswordPasskeyChallenge,
} from '../account-profile-contract';
import { readAuthUser } from './auth-value-guards.server';
import type { AuthRequest } from './create-auth-request.server';
import type { AuthTokenBundle } from './parse-auth-bundle.server';

export const githubBindingOperation = {
  scope: 'account.binding.bind',
  context: { provider: 'github' },
};
export const githubPasswordScope = 'account.password.set';

function invalidResponse(): AuthResult<never> {
  return { ok: false, error: { kind: 'invalid-response' } };
}

export function readBoundAuthUser(
  value: unknown,
  session: AuthTokenBundle,
  issuer: string,
): AuthResult<AuthUser> {
  const userObj = isRecord(value) && isRecord(value.user) ? value.user : value;
  const user = readAuthUser(userObj);
  if (!user) return invalidResponse();
  return user.id === session.user.id &&
    (session.user.issuer === undefined || session.user.issuer === issuer)
    ? { ok: true, data: { ...user, issuer } }
    : { ok: false, error: { kind: 'session-changed' } };
}

export function createAccountSecurityApi(
  request: AuthRequest,
  issuer: string,
  _clock: () => number,
) {
  return {
    getAccountProfile: (session: AuthTokenBundle) => getAccountProfile(request, session, issuer),
    beginGitHubBindingPasskey: (): Promise<AuthResult<PasswordPasskeyChallenge>> =>
      Promise.resolve({ ok: false, error: { kind: 'unsupported' } }),
    githubBindingProof: () =>
      Promise.resolve({ ok: true as const, data: { data: { proof_token: 'direct' } } }),
    setGitHubPassword: (session: AuthTokenBundle, input: { password: string }) =>
      setPassword(request, session, input.password),
    beginPasswordPasskey: (): Promise<AuthResult<PasswordPasskeyChallenge>> =>
      Promise.resolve({ ok: false, error: { kind: 'unsupported' } }),
    changePassword: (session: AuthTokenBundle, input: PasswordChangeInput) =>
      changePassword(request, session, input),
    updateProfile: (session: AuthTokenBundle, displayName: string) =>
      updateDisplayName(request, { session, issuer, displayName }),
    listSessions: (session: AuthTokenBundle) => listSessions(request, session),
    revokeSession: (session: AuthTokenBundle, sessionId: string) =>
      revokeSession(request, session, sessionId),
  };
}

function readOAuthIdentities(raw: unknown): OAuthIdentitySummary[] {
  if (!Array.isArray(raw)) return [];
  const items: OAuthIdentitySummary[] = [];
  for (const row of raw) {
    if (!isRecord(row)) continue;
    const provider = row.provider === 'github' || row.provider === 'google' ? row.provider : null;
    if (!provider) continue;
    items.push({
      provider,
      providerEmail: typeof row.provider_email === 'string' ? row.provider_email : null,
      providerUsername: typeof row.provider_username === 'string' ? row.provider_username : null,
      avatarUrl: typeof row.avatar_url === 'string' ? row.avatar_url : null,
      createdAt: typeof row.created_at === 'string' ? row.created_at : new Date().toISOString(),
    });
  }
  return items;
}

function readProfileEmail(userObj: Record<string, unknown>): string {
  return typeof userObj.email === 'string' && isControlFreeString(userObj.email, 320)
    ? userObj.email
    : '';
}

function readEnabledOAuthProviders(
  metaResult: Awaited<ReturnType<AuthRequest>>,
): Array<{ id: 'github' | 'google'; displayName: string }> {
  if (!metaResult.ok || !isRecord(metaResult.data.data) || !isRecord(metaResult.data.data.auth)) {
    return [];
  }
  const rawProviders = metaResult.data.data.auth.oauth_providers;
  if (!Array.isArray(rawProviders)) return [];
  const list: Array<{ id: 'github' | 'google'; displayName: string }> = [];
  for (const item of rawProviders) {
    if (!isRecord(item) || (item.id !== 'github' && item.id !== 'google')) continue;
    if (item.enabled === false) continue;
    const fallbackName = item.id === 'github' ? 'GitHub' : 'Google';
    list.push({
      id: item.id,
      displayName: typeof item.display_name === 'string' ? item.display_name : fallbackName,
    });
  }
  return list;
}

async function getAccountProfile(
  request: AuthRequest,
  session: AuthTokenBundle,
  issuer: string,
): Promise<AuthResult<AccountProfile>> {
  const [meResult, metaResult] = await Promise.all([
    request({ endpoint: 'self', session }),
    request({ endpoint: 'status' }),
  ]);
  if (!meResult.ok) return meResult;
  const payload = meResult.data.data;
  const userObj = isRecord(payload) && isRecord(payload.user) ? payload.user : payload;
  const user = readBoundAuthUser(userObj, session, issuer);
  if (!user.ok) return user;
  if (!isRecord(userObj)) return invalidResponse();
  const hasPassword = userObj.has_password !== false;
  const oauthIdentities = readOAuthIdentities(userObj.oauth_identities);
  const enabledOAuthProviders = readEnabledOAuthProviders(metaResult);
  const githubLinked = oauthIdentities.some((id) => id.provider === 'github');
  const githubEnabled = enabledOAuthProviders.some((p) => p.id === 'github');
  return {
    ok: true,
    data: {
      user: user.data,
      email: readProfileEmail(userObj),
      hasPassword,
      verification: hasPassword ? { ok: true, data: ['password'] } : null,
      oauthIdentities,
      enabledOAuthProviders,
      ...(githubEnabled || githubLinked
        ? {
            github: {
              linked: githubLinked,
              bindingMethods: githubLinked ? [] : ['password'],
              canSetPassword: !hasPassword,
            },
          }
        : {}),
    },
  };
}

async function changePassword(
  request: AuthRequest,
  session: AuthTokenBundle,
  input: PasswordChangeInput,
) {
  const result = await request({
    endpoint: 'password-update',
    session,
    body: {
      current_password: input.currentPassword,
      new_password: input.newPassword,
    },
  });
  if (!result.ok) return result;
  return {
    ok: true as const,
    data: {
      session,
      notificationWarning: false,
    },
  };
}

async function setPassword(request: AuthRequest, session: AuthTokenBundle, newPassword: string) {
  const result = await request({
    endpoint: 'set-password',
    session,
    body: { new_password: newPassword },
  });
  if (!result.ok) return result;
  return {
    ok: true as const,
    data: {
      session,
      notificationWarning: false,
    },
  };
}

async function updateDisplayName(
  request: AuthRequest,
  {
    session,
    issuer,
    displayName,
  }: { session: AuthTokenBundle; issuer: string; displayName: string },
): Promise<AuthResult<AuthUser>> {
  const result = await request({
    endpoint: 'update-profile',
    session,
    body: { display_name: displayName.trim() },
  });
  if (!result.ok) return result;
  return readBoundAuthUser(result.data.data, session, issuer);
}

export interface ActiveSessionSummary {
  id: string;
  userAgent: string | null;
  ip: string | null;
  createdAt: string;
  expiresAt: string;
  current: boolean;
}

async function listSessions(
  request: AuthRequest,
  session: AuthTokenBundle,
): Promise<AuthResult<ActiveSessionSummary[]>> {
  const result = await request({ endpoint: 'sessions', session });
  if (!result.ok) return result;
  const raw = result.data.data;
  const items = isRecord(raw) && Array.isArray(raw.items) ? raw.items : [];
  const parsed: ActiveSessionSummary[] = [];
  for (const row of items) {
    if (!isRecord(row) || typeof row.id !== 'string') continue;
    parsed.push({
      id: row.id,
      userAgent: typeof row.user_agent === 'string' ? row.user_agent : null,
      ip: typeof row.ip === 'string' ? row.ip : null,
      createdAt: typeof row.created_at === 'string' ? row.created_at : '',
      expiresAt: typeof row.expires_at === 'string' ? row.expires_at : '',
      current: row.current === true || row.id === session.sid,
    });
  }
  return { ok: true, data: parsed };
}

async function revokeSession(
  request: AuthRequest,
  session: AuthTokenBundle,
  sessionId: string,
): Promise<AuthResult<null>> {
  const result = await request({
    endpoint: 'revoke-session',
    pathParam: sessionId,
    session,
  });
  return result.ok ? { ok: true, data: null } : result;
}
