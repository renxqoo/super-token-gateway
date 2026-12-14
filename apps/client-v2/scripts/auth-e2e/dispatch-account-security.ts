import { randomBytes } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AuthTestAccount } from './auth-test-types';
import { readAuthTestJson } from './read-auth-test-json';
import { respondAuthTest } from './respond-auth-test';

const scope = 'account.password.change';

export async function dispatchAccountSecurity(
  request: IncomingMessage,
  response: ServerResponse,
  { account, url }: { account: AuthTestAccount; url: URL },
) {
  const path = url.pathname;
  if (path === '/api/verify/methods' && url.searchParams.get('scope') === scope) {
    respondAuthTest(response, { scope, methods: [{ method: 'password', available: true }] });
    return true;
  }
  if (path === '/api/verify' && request.method === 'POST') {
    const body = await readAuthTestJson(request);
    if (body?.scope === scope && body.method === 'password' && body.password === account.password) {
      account.passwordProof = randomBytes(32).toString('base64url');
      respondAuthTest(response, {
        scope,
        method: 'password',
        proof_token: account.passwordProof,
        expires_at: Math.floor(Date.now() / 1000) + 60,
      });
    } else rejectSecurity(response, 'SECURITY_VERIFICATION_FAILED');
    return true;
  }
  if (path === '/api/user/self' && request.method === 'PUT') {
    await updatePassword(request, response, account);
    return true;
  }
  return false;
}

async function updatePassword(
  request: IncomingMessage,
  response: ServerResponse,
  account: AuthTestAccount,
) {
  if (!account.passwordProof || request.headers['x-security-proof'] !== account.passwordProof) {
    rejectSecurity(response, 'SECURITY_PROOF_REQUIRED', 403);
    return;
  }
  delete account.passwordProof;
  const body = await readAuthTestJson(request);
  if (body?.original_password !== account.password) {
    rejectSecurity(response, 'CURRENT_PASSWORD_INVALID');
    return;
  }
  if (typeof body.password !== 'string' || body.password.length < 8 || body.password.length > 128) {
    rejectSecurity(response, 'PASSWORD_POLICY_REJECTED');
    return;
  }
  account.password = body.password;
  const [header, claims] = account.token.split('.');
  account.token = `${header}.${claims}.${randomBytes(32).toString('base64url')}`;
  respondAuthTest(response, {
    access_token: account.token,
    token_type: 'Bearer',
    access_expires_at: Math.floor((Date.now() + account.loginExpiresInMs) / 1000),
    session: { sid: account.sid, expires_at: Math.floor(Date.now() / 1000) + 2592000 },
    has_password: true,
    notification_warning: false,
  });
}

function rejectSecurity(response: ServerResponse, code: string, status = 200) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(JSON.stringify({ success: false, message: 'Security verification failed', code }));
}
