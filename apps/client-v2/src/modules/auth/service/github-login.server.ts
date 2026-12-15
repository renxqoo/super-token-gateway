import 'server-only';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { isRouteLanguageTag } from '../../../lib/language-tag';
import { isRecord } from '../../../lib/validation';
import type { PasswordChangeResult } from '../account-profile-contract';
import type { AuthResult, AuthSession, OAuthProviderId } from '../auth-contract';
import { gitHubLoginPage, localizedAuthPath } from '../github-login-contract';
import { getAuthReturnTo } from '../get-auth-return-to';
import type { AuthApi } from './create-auth-api.server';
import type { AuthConfig, AuthCookieJar, GitHubLoginService } from './auth-server-types';
import {
  githubCookie,
  oauthCookieName,
  parseAuthorization,
  parseVerification,
  parseReturn,
  parsePasswordProof,
  isFlowToken,
  type Authorization,
  type Verification,
  type Grant,
  type GitHubReturn,
  type PasswordProof,
} from './github-flow-cookie.server';
import {
  startGitHubAccount,
  finishGitHubAccount,
  beginBindPasskey,
  setGitHubPassword,
  unbindOAuthAccount,
} from './github-account.server';
import { parseAuthBundle, type AuthTokenBundle } from './parse-auth-bundle.server';

export interface GitHubRuntime {
  config: AuthConfig;
  api: AuthApi;
  clock: () => number;
  accept: (bundle: AuthTokenBundle, jar: AuthCookieJar) => Promise<AuthResult<AuthSession>>;
  session: (jar: AuthCookieJar, allowRefresh: boolean) => Promise<AuthResult<AuthTokenBundle>>;
  rotate: (
    result: PasswordChangeResult & { session: AuthTokenBundle | null },
    jar: AuthCookieJar,
  ) => Promise<AuthResult<PasswordChangeResult>>;
}

export function createGitHubLoginService(runtime: GitHubRuntime): GitHubLoginService {
  const authorization = githubCookie(runtime, 'flow', parseAuthorization);
  const mfa = githubCookie(runtime, 'mfa', parseVerification);
  const proof = githubCookie(runtime, 'proof', parsePasswordProof);
  const flowRuntime = { ...runtime, authorization, mfa, proof };
  return {
    start: (jar, ...args: [unknown, unknown, OAuthProviderId?]) =>
      startOAuthLogin(flowRuntime, jar, {
        locale: args[0],
        next: args[1],
        provider: args[2] ?? 'github',
      }),
    startAccount: (jar, input) => {
      const provider: OAuthProviderId = input.provider === 'google' ? 'google' : 'github';
      return startGitHubAccount(flowRuntime, jar, {
        ...input,
        provider,
        authorize: (account) =>
          startOAuthLogin(flowRuntime, jar, {
            locale: input.locale,
            next: '/console/profile',
            provider,
            account,
          }),
      });
    },
    unbindAccount: (jar, owner, provider) =>
      unbindOAuthAccount(flowRuntime, jar, { owner, provider }),
    beginBindPasskey: (jar, owner) => beginBindPasskey(flowRuntime, jar, owner),
    hasPasswordProof: () => Promise.resolve(true),
    setPassword: (jar, input) => setGitHubPassword(flowRuntime, jar, input),
    clear: (jar) => {
      for (const [name, cookie] of [
        ['flow', authorization],
        ['mfa', mfa],
        ['proof', proof],
      ] as const)
        if (jar.getAll(oauthCookieName(runtime.config, name)).length > 0) cookie.clear(jar);
    },
    stage: (jar, query, provider = 'github') =>
      stageOAuthReturn(flowRuntime, jar, { query, provider }),
    finish: (jar, receipt) => finishOAuthLogin(flowRuntime, jar, receipt),
    readChallenge: () => Promise.resolve([]),
    beginPasskey: () => Promise.resolve({ ok: false, error: { kind: 'unsupported' } }),
    verify: () => Promise.resolve({ ok: false, error: { kind: 'unsupported' } }),
  };
}

export interface FlowRuntime extends GitHubRuntime {
  authorization: ReturnType<typeof githubCookie<Authorization>>;
  mfa: ReturnType<typeof githubCookie<Verification>>;
  proof: ReturnType<typeof githubCookie<PasswordProof>>;
}

function readOAuthStartData(
  raw: unknown,
  provider: OAuthProviderId,
  now: number,
): { authorizeUrl: string; state: string; expiresAt: number } | null {
  if (!isRecord(raw)) return null;
  const authorizeUrl = typeof raw.authorize_url === 'string' ? raw.authorize_url : null;
  const state = typeof raw.state === 'string' ? raw.state : null;
  const expiresAt = readExpiry(raw.expires_at, now, 600_000);
  if (!authorizeUrl || !state || !isFlowToken(state) || !expiresAt) return null;
  if (!isAllowedAuthorizeTarget(provider, authorizeUrl)) return null;
  return { authorizeUrl, state, expiresAt };
}

async function startOAuthLogin(
  { config, api, clock, authorization, mfa }: FlowRuntime,
  jar: AuthCookieJar,
  {
    locale,
    next,
    provider,
    account,
  }: {
    locale: unknown;
    next: unknown;
    provider: OAuthProviderId;
    account?: { intent: 'bind' | 'verify'; session: AuthTokenBundle };
  },
) {
  const fallback = gitHubLoginPage(locale, next, 'failed');
  if (!isRouteLanguageTag(locale)) return fallback;
  const result = await api.startOAuth(provider, {
    redirectUri: `${config.appOrigin}/oauth/${provider}`,
    intent: account?.intent === 'bind' ? 'bind' : 'login',
    session: account?.session,
  });
  const parsed = result.ok ? readOAuthStartData(result.data.data, provider, clock()) : null;
  if (!parsed) return fallback;
  const written = await authorization.write(jar, {
    stage: 'authorization',
    provider,
    token: parsed.state,
    browserBinding: randomBytes(32).toString('base64url'),
    expiresAt: parsed.expiresAt,
    locale,
    next: getAuthReturnTo(next),
    ...(account ? { account: { intent: account.intent, sid: account.session.sid } } : {}),
  });
  if (!written.ok) return fallback;
  mfa.clear(jar);
  return parsed.authorizeUrl;
}

async function stageOAuthReturn(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  { query, provider }: { query: URLSearchParams; provider: OAuthProviderId },
) {
  const { authorization, clock } = runtime;
  const read = await authorization.read(jar);
  const flow = read.ok ? read.data : null;
  if (!flow || flow.provider !== provider || !matchesState(query, flow.token))
    return gitHubLoginPage(null, null, 'failed');
  const grant = readGrant(query);
  const fallback = gitHubLoginPage(flow.locale, flow.next, 'failed');
  if (!grant) return fallback;
  const receipt = callbackReceipt(flow.token);
  const pending = githubCookie<GitHubReturn>(runtime, `return-${receipt}`, parseReturn);
  const expiresAt = Math.min(flow.expiresAt, clock() + 60_000);
  const saved = await pending.write(jar, { provider, token: flow.token, expiresAt, grant });
  return saved.ok ? localizedAuthPath(flow.locale, `/github-return?receipt=${receipt}`) : fallback;
}

async function finishOAuthLogin(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  receipt: unknown,
): Promise<AuthResult<string>> {
  const { authorization } = runtime;
  const read = await authorization.read(jar);
  const flow = read.ok ? read.data : null;
  if (!flow || receipt !== callbackReceipt(flow.token)) return expiredVerification();
  const pending = githubCookie<GitHubReturn>(runtime, `return-${receipt}`, parseReturn);
  const staged = await pending.read(jar);
  if (!staged.ok || !staged.data || staged.data.token !== flow.token) return expiredVerification();
  pending.clear(jar);
  authorization.clear(jar);
  return flow.account
    ? finishGitHubAccount(runtime, jar, { flow, grant: staged.data.grant, account: flow.account })
    : finishOAuthSignIn(runtime, jar, { flow, grant: staged.data.grant });
}

async function finishOAuthSignIn(
  runtime: FlowRuntime,
  jar: AuthCookieJar,
  { flow, grant }: { flow: Authorization; grant: Grant },
): Promise<AuthResult<string>> {
  const fallback = gitHubLoginPage(flow.locale, flow.next, 'failed');
  if ('error' in grant) return { ok: true, data: fallback };
  const redirectUri = `${runtime.config.appOrigin}/oauth/${flow.provider}`;
  const result = await runtime.api.completeOAuth(flow.provider, {
    body: { state: flow.token, code: grant.code, redirect_uri: redirectUri },
    origin: runtime.config.appOrigin,
  });
  if (!result.ok) {
    const code = result.error.upstreamCode;
    if (code === 'email_exists' || code === 'oauth_account_exists') {
      return { ok: true, data: gitHubLoginPage(flow.locale, flow.next, 'existing') };
    }
    return { ok: true, data: fallback };
  }
  const bundle = parseAuthBundle(result.data, runtime.clock());
  if (!bundle.ok) return { ok: true, data: fallback };
  const accepted = await runtime.accept(bundle.data, jar);
  if (!accepted.ok) return { ok: true, data: fallback };
  return { ok: true, data: localizedAuthPath(flow.locale, flow.next) };
}

function isAllowedAuthorizeTarget(provider: OAuthProviderId, raw: string): boolean {
  try {
    const url = new URL(raw);
    if (url.protocol !== 'https:') return false;
    if (provider === 'github') return url.origin === 'https://github.com';
    return url.origin === 'https://accounts.google.com';
  } catch {
    return false;
  }
}

function readExpiry(value: unknown, now: number, fallbackMs: number): number | null {
  if (typeof value === 'string') {
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed) && parsed > now) return Math.min(parsed, now + 900_000);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const ms = value > 1e12 ? value : value * 1000;
    if (ms > now) return Math.min(ms, now + 900_000);
  }
  return now + fallbackMs;
}

function matchesState(query: URLSearchParams, expected: string): boolean {
  const actual = query.get('state');
  if (!actual || actual.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(actual), Buffer.from(expected));
}

function readGrant(query: URLSearchParams): Grant | null {
  const code = query.get('code');
  const error = query.get('error');
  if (code && !error && code.length <= 2048) return { code };
  if (error && error.length <= 256) return { error };
  return null;
}

function callbackReceipt(state: string): string {
  return createHash('sha256').update(`oauth-return:${state}`).digest('base64url').slice(0, 24);
}

function expiredVerification(): AuthResult<never> {
  return { ok: false, error: { kind: 'unauthenticated' } };
}
