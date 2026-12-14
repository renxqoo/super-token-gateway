import 'server-only';
import { isRecord } from '../../../lib/validation';
import type { PasswordChangeResult, PasswordPasskeyChallenge } from '../account-profile-contract';
import type { AuthResult, OAuthProviderId } from '../auth-contract';
import { isValidRegistrationPassword } from '../auth-credential-validation';
import { localizedAuthPath } from '../github-login-contract';
import type { Authorization, GitHubAccountIdentity, Grant } from './github-flow-cookie.server';
import type { FlowRuntime, GitHubRuntime } from './github-login.server';
import type { AuthTokenBundle } from './parse-auth-bundle.server';
import type { AuthCookieJar } from './auth-server-types';

async function getOwnedGitHubSession(runtime: GitHubRuntime, jar: AuthCookieJar, owner: unknown) {
  const found = await runtime.session(jar, false);
  if (!found.ok) return found;
  const { user } = found.data;
  return isRecord(owner) && owner.id === user.id && owner.issuer === user.issuer
    ? found
    : { ok: false as const, error: { kind: 'session-changed' as const } };
}

export async function beginBindPasskey(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  owner: unknown,
): Promise<AuthResult<PasswordPasskeyChallenge>> {
  const session = await getOwnedGitHubSession(runtime, jar, owner);
  return session.ok ? runtime.api.beginGitHubBindingPasskey() : session;
}

export async function startGitHubAccount(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  {
    owner,
    request,
    authorize,
    provider = 'github',
  }: {
    owner: unknown;
    request: unknown;
    provider?: OAuthProviderId;
    authorize: (account: {
      intent: 'bind' | 'verify';
      session: AuthTokenBundle;
    }) => Promise<string>;
  },
): Promise<AuthResult<string>> {
  if (!isRecord(request) || (request.intent !== 'bind' && request.intent !== 'verify'))
    return invalidGitHubInput();
  const session = await getOwnedGitHubSession(runtime, jar, owner);
  if (!session.ok) return session;
  const location = await authorize({
    intent: request.intent,
    session: session.data,
  });
  const allowedOrigin =
    provider === 'google' ? 'https://accounts.google.com/' : 'https://github.com/';
  return location.startsWith(allowedOrigin) ? { ok: true, data: location } : invalidGitHubInput();
}

export async function finishGitHubAccount(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  { flow, grant, account }: { flow: Authorization; grant: Grant; account: GitHubAccountIdentity },
): Promise<AuthResult<string>> {
  const base = localizedAuthPath(flow.locale, '/console/profile');
  const failed = { ok: true as const, data: `${base}?oauth=failed&provider=${flow.provider}` };
  const session = await runtime.session(jar, true);
  if (!session.ok || session.data.sid !== account.sid || 'error' in grant) return failed;
  const redirectUri = `${runtime.config.appOrigin}/oauth/${flow.provider}`;
  const result = await runtime.api.completeOAuth(flow.provider, {
    body: { state: flow.token, code: grant.code, redirect_uri: redirectUri },
    origin: runtime.config.appOrigin,
    session: session.data,
  });
  if (!result.ok) return failed;
  return { ok: true, data: `${base}?oauth=bound&provider=${flow.provider}` };
}

export async function setGitHubPassword(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  { owner, password }: { owner: unknown; password: unknown },
): Promise<AuthResult<PasswordChangeResult>> {
  if (!isValidRegistrationPassword(password)) return invalidGitHubInput();
  const session = await getOwnedGitHubSession(runtime, jar, owner);
  if (!session.ok) return session;
  const result = await runtime.api.setGitHubPassword(session.data, { password });
  return result.ok ? runtime.rotate(result.data, jar) : result;
}

export async function unbindOAuthAccount(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  { owner, provider }: { owner: unknown; provider: OAuthProviderId },
): Promise<AuthResult<null>> {
  const session = await getOwnedGitHubSession(runtime, jar, owner);
  if (!session.ok) return session;
  return runtime.api.unbindOAuth(provider, session.data);
}

function invalidGitHubInput(): AuthResult<never> {
  return { ok: false, error: { kind: 'validation' } };
}
