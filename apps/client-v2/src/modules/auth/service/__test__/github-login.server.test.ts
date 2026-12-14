import { describe, expect, it } from 'vitest';
import { isRecord } from '../../../../lib/validation';
import { createAuthService } from '../create-auth-service.server';
import { createSessionCookie } from '../create-session-cookie.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  accountProof,
  environment,
  fetchUrl,
  fetchBody,
  makeJar,
  now,
  queueFetch,
  response,
  session,
} from '../../testing/auth-fixtures.server';

const origin = 'https://oneaster.test';
const callback = `${origin}/oauth/github`;
const state = 's'.repeat(43);
const verification = 'v'.repeat(43);
const passkeyFlow = 'p'.repeat(43);
const user = { id: 7, username: 'octocat' };
const config = readAuthConfig({
  ...environment,
  ONEASTER_APP_ORIGIN: origin,
  ONEASTER_LOGIN_PROXY_TOKEN: undefined,
});

function authorization(url = 'https://github.com/login/oauth/authorize', flow = state) {
  const target = new URL(url);
  target.search = new URLSearchParams({
    client_id: 'github-test-client',
    redirect_uri: callback,
    state: flow,
    response_type: 'code',
    code_challenge_method: 'S256',
    code_challenge: 'c'.repeat(43),
    scope: 'user:email',
  }).toString();
  return response({
    authorization_url: target.href,
    redirect_uri: callback,
    flow_token: flow,
    expires_at: now / 1000 + 600,
  });
}

function bundle(extra: Record<string, unknown> = {}) {
  return response(
    {
      user,
      access_token: 'header.payload.signature',
      token_type: 'Bearer',
      access_expires_at: now / 1000 + 900,
      session: { sid: 'sid', expires_at: now / 1000 + 3600 },
      ...extra,
    },
    { headers: { 'set-cookie': 'new_api_refresh=sid.secret; HttpOnly; Secure' } },
  );
}

function challenge(method: '2fa' | 'passkey') {
  return response({
    require_verification: true,
    flow_token: verification,
    expires_at: now / 1000 + 300,
    methods: [{ method, available: true }],
  });
}

function fixture(...responses: Response[]) {
  let time = now;
  const fetcher = queueFetch(...responses);
  const service = createAuthService(config, {
    fetch: fetcher,
    clock: () => time,
    requestHeaders: new Headers({
      'x-oneaster-client-ip': '203.0.113.7',
      referer: 'https://github.com/',
    }),
  });
  const { jar, calls } = makeJar();
  return {
    ...service,
    jar,
    calls,
    payload: (index: number): unknown => JSON.parse(fetchBody(fetcher.mock.calls[index][1]?.body)),
    paths: () => fetcher.mock.calls.map(([url]) => new URL(fetchUrl(url)).pathname),
    headers: (index: number) => new Headers(fetcher.mock.calls[index][1]?.headers),
    advance: (ms: number) => {
      time += ms;
    },
  };
}

async function completeGitHub(
  f: ReturnType<typeof fixture>,
  jar: ReturnType<typeof makeJar>['jar'],
  query: URLSearchParams,
) {
  const path = await f.github.stage(jar, query);
  const receipt = getReceipt(path);
  if (!receipt) return path;
  const result = await f.github.finish(jar, receipt);
  return result.ok ? result.data : '/login?github=failed';
}

function getReceipt(path: string) {
  return new URL(path, origin).searchParams.get('receipt');
}

function callbackQuery(parameters: Record<string, string> = { state, code: 'github-code' }) {
  return new URLSearchParams(parameters);
}

function securityProof(scope: string, method: 'password' | 'oauth') {
  return response({ scope, method, proof_token: accountProof, expires_at: now / 1000 + 120 });
}

async function signedInFixture(...responses: Response[]) {
  const f = fixture(...responses);
  if (!config.ok) throw new Error('Expected a valid auth configuration');
  const cookie = createSessionCookie(config.data, () => now);
  const writeSession = (sid: string) =>
    cookie.write(f.jar, { ...session, sid, refreshToken: `${sid}.secret` });
  expect(await writeSession(session.sid)).toMatchObject({ ok: true });
  return { ...f, writeSession, readSession: () => cookie.read(f.jar) };
}

describe('GitHub OAuth BFF', () => {
  it('presents gateway capability on HTTPS without changing password availability', async () => {
    const f = fixture(
      response({
        register_enabled: true,
        password_register_enabled: true,
        password_login_enabled: false,
        password_login_encryption_enabled: false,
        email_verification: false,
        turnstile_check: false,
        github_oauth: true,
      }),
    );
    expect(await f.getStatus()).toMatchObject({
      ok: true,
      data: { githubLoginEnabled: true, passwordLoginEnabled: false },
    });
  });

  it('binds the callback to the initiating browser and uses the encrypted native session', async () => {
    const f = fixture(authorization(), bundle(), response(user), response(user));
    const location = await f.github.start(f.jar, 'zh', '/console/keys');
    expect(new URL(location).origin).toBe('https://github.com');
    const initialCookie = f.calls.find((item) => item.value);
    expect(initialCookie).toMatchObject({
      name: '__Host-oneaster-github-flow',
      options: { secure: true, httpOnly: true, sameSite: 'lax', path: '/', maxAge: 600 },
    });
    const payload = f.payload(0);
    if (!isRecord(payload) || typeof payload.browser_binding !== 'string')
      throw new Error('Expected a browser binding');
    const { browser_binding: binding } = payload;
    expect(f.payload(0)).toEqual({
      provider: 'github',
      intent: 'login',
      browser_binding: expect.stringMatching(/^[\w-]{43}$/),
    });
    expect([initialCookie?.value, location].join(' ')).not.toContain(binding);

    expect(await completeGitHub(f, makeJar().jar, callbackQuery())).toContain('github=failed');
    expect(
      await completeGitHub(f, f.jar, callbackQuery({ state: 'x'.repeat(43), code: 'github-code' })),
    ).toContain('github=failed');
    expect(f.paths()).toEqual(['/api/oauth/state']);
    const locationAfterCallback = await f.github.stage(f.jar, callbackQuery());
    expect(locationAfterCallback).toMatch(/^\/zh\/github-return\?receipt=[\w-]{22}$/);
    expect(f.paths()).toEqual(['/api/oauth/state']);
    expect(await f.getSnapshot(f.jar)).toEqual({ status: 'anonymous' });
    expect(await f.github.finish(f.jar, getReceipt(locationAfterCallback))).toEqual({
      ok: true,
      data: '/zh/console/keys',
    });
    expect(f.paths()).toEqual(['/api/oauth/state', '/api/oauth/github', '/api/user/self']);
    const callbackHeaders = f.headers(1);
    expect(callbackHeaders.get('origin')).toBe(origin);
    expect(callbackHeaders.has('referer')).toBe(false);
    expect(f.payload(1)).toEqual({ state, code: 'github-code', browser_binding: binding });
    expect(await completeGitHub(f, f.jar, callbackQuery())).toContain('github=failed');
    expect(await f.getSnapshot(f.jar)).toMatchObject({
      status: 'authenticated',
      session: { user: { id: '7' } },
    });
    expect(JSON.stringify(f.calls)).not.toMatch(/sid\.secret|header\.payload|github-code/);
  });

  it('rejects an authorization URL outside GitHub and expired browser state', async () => {
    const rejected = fixture(authorization('https://other.test/login/oauth/authorize'));
    expect(await rejected.github.start(rejected.jar, 'en', '//other.test')).toBe(
      '/login?next=%2Fconsole&github=failed',
    );
    expect(rejected.calls.some((item) => item.value)).toBe(false);

    const expired = fixture(authorization());
    await expired.github.start(expired.jar, 'en', '/console');
    expired.advance(600_000);
    expect(await completeGitHub(expired, expired.jar, callbackQuery())).toContain('github=failed');
    expect(expired.paths()).toEqual(['/api/oauth/state']);
  });

  it('prevents a stale return page from consuming a newer authorization', async () => {
    const newState = 'n'.repeat(43);
    const f = fixture(
      authorization(),
      authorization(undefined, newState),
      bundle(),
      response(user),
    );
    await f.github.start(f.jar, 'en', '/console');
    const previous = await f.github.stage(f.jar, callbackQuery());
    await f.github.start(f.jar, 'en', '/console/keys');
    const current = await f.github.stage(
      f.jar,
      callbackQuery({ state: newState, code: 'new-code' }),
    );
    expect(await f.github.finish(f.jar, getReceipt(previous))).toMatchObject({ ok: false });
    expect(f.paths()).toEqual(['/api/oauth/state', '/api/oauth/state']);
    expect(await f.github.finish(f.jar, getReceipt(current))).toEqual({
      ok: true,
      data: '/console/keys',
    });
  });

  it('offers profile binding when the gateway reports a verified email collision', async () => {
    const f = fixture(
      authorization(),
      response(null, { status: 409, code: 'EMAIL_ALREADY_TAKEN' }),
    );
    await f.github.start(f.jar, 'en', '/console/keys');
    expect(await completeGitHub(f, f.jar, callbackQuery())).toBe(
      '/login?next=%2Fconsole%2Fprofile&github=existing',
    );
    expect(await f.getSnapshot(f.jar)).toEqual({ status: 'anonymous' });
  });

  it('binds with a scoped password proof and requires the same session at return', async () => {
    const f = await signedInFixture(
      response({ enabled: false }),
      securityProof('account.binding.bind', 'password'),
      authorization(),
      response({ enabled: false }),
      securityProof('account.binding.bind', 'password'),
      authorization(),
      response({ action: 'bind' }),
    );
    const start = () =>
      f.github.startAccount(f.jar, {
        owner: session.user,
        locale: 'en',
        request: {
          intent: 'bind',
          verification: { method: 'password' },
          currentPassword: 'password',
        },
      });
    expect(await start()).toMatchObject({ ok: true });
    expect(f.payload(1)).toMatchObject({
      scope: 'account.binding.bind',
      context: { provider: 'github' },
      method: 'password',
    });
    expect(f.payload(2)).toMatchObject({ intent: 'bind' });
    expect(f.headers(2).get('x-security-proof')).toBe(accountProof);
    await f.writeSession('different-session');
    expect(await completeGitHub(f, f.jar, callbackQuery())).toBe('/console/profile?github=failed');
    expect(f.paths()).not.toContain('/api/oauth/github');

    expect(await start()).toMatchObject({ ok: true });
    expect(await completeGitHub(f, f.jar, callbackQuery())).toBe('/console/profile?github=bound');
    expect(f.headers(6).get('authorization')).toBe(`Bearer ${session.accessToken}`);
    expect(await f.readSession()).toMatchObject({ data: { sid: 'different-session' } });
  });

  it('uses a session-bound OAuth proof once for first-password setup and rotates the session', async () => {
    const f = await signedInFixture(
      authorization(),
      securityProof('account.password.set', 'oauth'),
      bundle({ has_password: true, access_token: 'rotated.payload.signature' }),
    );
    expect(
      await f.github.startAccount(f.jar, {
        owner: session.user,
        locale: 'zh',
        request: { intent: 'verify' },
      }),
    ).toMatchObject({ ok: true });
    expect(f.payload(0)).toMatchObject({ intent: 'verify', scope: 'account.password.set' });
    expect(await completeGitHub(f, f.jar, callbackQuery())).toBe(
      '/zh/console/profile?github=verified',
    );
    expect(await f.github.hasPasswordProof(f.jar)).toBe(true);
    const setPassword = () =>
      f.github.setPassword(f.jar, { owner: session.user, password: 'new-password-1234' });
    await f.writeSession('different-session');
    expect(await f.github.hasPasswordProof(f.jar)).toBe(false);
    expect(await setPassword()).toMatchObject({ ok: false });
    await f.writeSession(session.sid);
    expect(await setPassword()).toMatchObject({ ok: true });
    expect(f.headers(2).get('x-security-proof')).toBe(accountProof);
    expect(await f.readSession()).toMatchObject({
      data: { accessToken: 'rotated.payload.signature' },
    });
    expect(await setPassword()).toMatchObject({ ok: false });
    expect(JSON.stringify(f.calls)).not.toContain(accountProof);
  });

  it('forwards a valid denial once and strips raw provider errors from the redirect', async () => {
    const f = fixture(
      authorization(),
      response(null, { success: false, message: 'unexpected detail' }),
    );
    await f.github.start(f.jar, 'en', '/console');
    const malformed = callbackQuery({ state, code: 'github-code', error: 'access_denied' });
    expect(await completeGitHub(f, f.jar, malformed)).toBe('/login?next=%2Fconsole&github=failed');
    expect(f.paths()).toEqual(['/api/oauth/state']);

    const denial = fixture(authorization(), response(null, { success: false }));
    await denial.github.start(denial.jar, 'en', '/console');
    expect(
      await completeGitHub(denial, denial.jar, callbackQuery({ state, error: 'access_denied' })),
    ).toBe('/login?next=%2Fconsole&github=failed');
    expect(denial.payload(1)).toMatchObject({ state, error: 'access_denied' });
    expect(await completeGitHub(denial, denial.jar, callbackQuery())).toContain('github=failed');
    expect(denial.paths()).toEqual(['/api/oauth/state', '/api/oauth/github']);
  });

  it('completes only the offered second factor using the sealed challenge', async () => {
    const f = fixture(
      authorization(),
      challenge('2fa'),
      response(null, { success: false }),
      bundle(),
      response(user),
    );
    await f.github.start(f.jar, 'en', '/console/profile');
    expect(await completeGitHub(f, f.jar, callbackQuery())).toBe(
      '/login?next=%2Fconsole%2Fprofile&github=verify',
    );
    expect(await f.github.readChallenge(f.jar)).toEqual(['2fa']);
    expect(await f.getSnapshot(f.jar)).toEqual({ status: 'anonymous' });
    expect(await f.github.beginPasskey(f.jar)).toMatchObject({ ok: false });
    expect(await f.github.verify(makeJar().jar, '123456')).toMatchObject({ ok: false });
    expect(await f.github.verify(f.jar, '999999')).toMatchObject({ ok: false });
    expect(f.payload(2)).toEqual({ flow_token: verification, method: '2fa', code: '999999' });
    expect(await f.github.verify(f.jar, 'ABCD-EFGH')).toEqual({
      ok: true,
      data: '/console/profile',
    });
    expect(await f.github.readChallenge(f.jar)).toEqual([]);
    expect(await f.github.verify(f.jar, 'ABCD-EFGH')).toMatchObject({ ok: false });
  });

  it('keeps both native Passkey flow tokens server-side and forwards the browser assertion', async () => {
    const options = { challenge: 'challenge', rpId: 'oneaster.test', userVerification: 'required' };
    const credential = {
      id: 'credential',
      rawId: 'credential',
      type: 'public-key',
      response: {
        authenticatorData: 'authData',
        clientDataJSON: 'clientData',
        signature: 'signature',
      },
      clientExtensionResults: {},
    };
    const f = fixture(
      authorization(),
      challenge('passkey'),
      response({ flow_token: passkeyFlow, options: { publicKey: options } }),
      bundle(),
      response(user),
    );
    await f.github.start(f.jar, 'en', '/console');
    await completeGitHub(f, f.jar, callbackQuery());
    expect(await f.github.verify(f.jar, credential)).toMatchObject({ ok: false });
    expect(await f.github.beginPasskey(f.jar)).toEqual({ ok: true, data: options });
    expect(f.payload(2)).toEqual({ flow_token: verification });
    expect(await f.github.verify(f.jar, credential)).toEqual({ ok: true, data: '/console' });
    expect(f.payload(3)).toEqual({
      flow_token: verification,
      passkey_flow_token: passkeyFlow,
      credential,
    });
  });
});
