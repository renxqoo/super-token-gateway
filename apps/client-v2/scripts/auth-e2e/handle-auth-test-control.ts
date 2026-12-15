import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount, AuthTestState } from './auth-test-types';
import { authStatusProbe, createAuthTestAccount } from './create-auth-test-state';
import { readAuthTestJson } from './read-auth-test-json';

function updateAccount(account: AuthTestAccount, input: Record<string, unknown>) {
  if (input.role === 1 || input.role === 10) account.role = input.role;
  if (typeof input.password === 'string') account.password = input.password;
  if (typeof input.malformedLogin === 'boolean') account.malformedLogin = input.malformedLogin;
  if (
    typeof input.loginExpiresInMs === 'number' &&
    Number.isSafeInteger(input.loginExpiresInMs) &&
    input.loginExpiresInMs >= 1000 &&
    input.loginExpiresInMs <= 3600000
  )
    account.loginExpiresInMs = input.loginExpiresInMs;
  for (const key of ['self', 'logout'] as const) {
    if (
      input[key] === 'success' ||
      input[key] === 'unauthenticated' ||
      input[key] === 'unavailable' ||
      input[key] === 'business-failure'
    )
      account[key] = input[key];
  }
}

export async function handleAuthTestControl(
  request: IncomingMessage,
  response: ServerResponse,
  state: AuthTestState,
) {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  const input = await readAuthTestJson(request);
  if (
    !input ||
    typeof input.username !== 'string' ||
    !/^[\w-]{1,64}$/.test(input.username) ||
    (Object.hasOwn(input, 'publicAuthStatusUnavailable') &&
      typeof input.publicAuthStatusUnavailable !== 'boolean')
  ) {
    response.writeHead(400).end(JSON.stringify({ error: 'Invalid local test control' }));
    return;
  }
  const status = updateStatusProbe(state, request.headers['user-agent'], input);
  let account = state.accounts.get(input.username);
  if (!account || input.reset === true) {
    account = createAuthTestAccount(input.username, String(100 + state.accounts.size));
    state.accounts.set(input.username, account);
  }
  updateAccount(account, input);
  const { teamWorkspaces } = input;
  if (teamWorkspaces === 'empty' || teamWorkspaces === 'member' || teamWorkspaces === 'multiple')
    account.teamWorkspaces = teamWorkspaces;
  if (typeof input.publicQuotesDelayed === 'boolean')
    state.publicQuotesDelayed = input.publicQuotesDelayed;
  response.end(
    JSON.stringify({
      username: account.username,
      ...registrationMetrics(account, input.readRegistrationEmail, state),
      id: account.id,
      gatewayBaseURL: state.gatewayBaseURL,
      revoked: account.revoked,
      loginCount: account.loginCount,
      refreshCount: account.refreshCount,
      selfCount: account.selfCount,
      logoutCount: account.logoutCount,
      statusReadCount: status.reads,
    }),
  );
}

function registrationMetrics(account: AuthTestAccount, inbox: unknown, state: AuthTestState) {
  return {
    ...(account.email ? { registrationEmail: account.email } : {}),
    ...(typeof inbox === 'string' ? { registrationCode: state.registrationCodes.get(inbox) } : {}),
  };
}

function updateStatusProbe(
  state: AuthTestState,
  agent: string | undefined,
  input: Record<string, unknown>,
) {
  const status = authStatusProbe(state, agent);
  if (input.reset === true) {
    status.unavailable = false;
    status.reads = 0;
  }
  if (typeof input.publicAuthStatusUnavailable === 'boolean')
    status.unavailable = input.publicAuthStatusUnavailable;
  return status;
}
