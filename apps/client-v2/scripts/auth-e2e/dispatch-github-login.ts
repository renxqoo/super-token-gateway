import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestState } from './auth-test-types';
import { createAuthTestAccount } from './create-auth-test-state';
import { readAuthTestJson } from './read-auth-test-json';
import { respondAuthBundle, respondAuthTest } from './respond-auth-test';

export const githubLoginTestAgent = 'OneAster-GitHub-Browser-Test';
const authorizations = new Map<string, { binding: string; origin: string }>();
const verification = new Set<string>();
const endpoints = new Set(['/api/oauth/state', '/api/oauth/github', '/api/user/login/verify']);

export async function dispatchGitHubLogin(
  request: IncomingMessage,
  response: ServerResponse,
  { state, path }: { state: AuthTestState; path: string },
) {
  if (!endpoints.has(path) || request.method !== 'POST') return false;
  const input = await readAuthTestJson(request);
  const { origin } = request.headers;
  if (path === '/api/oauth/state') startAuthorization(response, input, origin);
  else if (path === '/api/oauth/github') completeAuthorization(response, input, origin);
  else verifyGitHubFactor(response, input, state);
  return true;
}

type TestInput = Awaited<ReturnType<typeof readAuthTestJson>>;

function startAuthorization(response: ServerResponse, input: TestInput, origin?: string) {
  const binding = input?.browser_binding;
  if (
    input?.provider !== 'github' ||
    input.intent !== 'login' ||
    typeof binding !== 'string' ||
    !origin
  ) {
    respondAuthTest(response, null, 400);
    return;
  }
  const token = randomBytes(32).toString('base64url');
  const redirect = `${origin}/oauth/github`;
  authorizations.set(token, { binding, origin });
  const auth = new URL('https://github.com/login/oauth/authorize');
  auth.search = new URLSearchParams({
    response_type: 'code',
    client_id: 'fake-client',
    redirect_uri: redirect,
    state: token,
    scope: 'user:email',
    code_challenge_method: 'S256',
    code_challenge: 'c'.repeat(43),
  }).toString();
  respondAuthTest(response, {
    flow_token: token,
    authorization_url: auth.href,
    redirect_uri: redirect,
    expires_at: Math.floor(Date.now() / 1000) + 600,
  });
}

function completeAuthorization(response: ServerResponse, input: TestInput, origin?: string) {
  const token = input?.state;
  const flow = typeof token === 'string' ? authorizations.get(token) : undefined;
  if (
    typeof token !== 'string' ||
    !flow ||
    input?.code !== 'github-browser-test-code' ||
    flow.binding !== input.browser_binding ||
    flow.origin !== origin
  ) {
    respondAuthTest(response, null, 403);
    return;
  }
  authorizations.delete(token);
  const factor = randomBytes(32).toString('base64url');
  verification.add(factor);
  respondAuthTest(response, {
    require_verification: true,
    flow_token: factor,
    expires_at: Math.floor(Date.now() / 1000) + 300,
    methods: [{ method: '2fa', available: true }],
  });
}

function verifyGitHubFactor(response: ServerResponse, input: TestInput, state: AuthTestState) {
  const factor = input?.flow_token;
  if (
    typeof factor !== 'string' ||
    input?.code !== '246810' ||
    input.method !== '2fa' ||
    !verification.delete(factor)
  ) {
    respondAuthTest(response, null, 403);
    return;
  }
  const account = createAuthTestAccount('github-browser-user', '17001');
  state.accounts.set(account.username, account);
  respondAuthBundle(response, account);
}
