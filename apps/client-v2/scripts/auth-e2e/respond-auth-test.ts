import type { ServerResponse } from 'node:http';
import type { AuthTestAccount, AuthTestFailure } from './auth-test-types';
import { accessToken, safeAuthTestUser } from './create-auth-test-state';

export function respondGatewayTest(response: ServerResponse, data: unknown, status = 200) {
  response
    .writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
    .end(
      JSON.stringify(
        status < 400
          ? { data }
          : {
              error: {
                code: status === 404 ? 'not_found' : 'invalid_input',
                message: 'Request failed',
              },
            },
      ),
    );
}

export function respondAuthTest(
  response: ServerResponse,
  data: unknown = null,
  status: number | 'business-failure' = 200,
) {
  response.setHeader('Content-Type', 'application/json');
  response.setHeader('Cache-Control', 'no-store');
  response
    .writeHead(status === 'business-failure' ? 200 : status)
    .end(
      JSON.stringify(
        typeof status === 'number' && status < 400
          ? { success: true, data }
          : { success: false, message: status === 401 ? 'Please sign in' : 'Request failed' },
      ),
    );
}

export function respondAuthFailure(response: ServerResponse, failure: AuthTestFailure) {
  if (failure === 'success') return false;
  if (failure === 'business-failure') respondAuthTest(response, null, failure);
  else respondAuthTest(response, null, failure === 'unauthenticated' ? 401 : 503);
  return true;
}

export function respondAuthBundle(response: ServerResponse, account: AuthTestAccount) {
  response.setHeader(
    'Set-Cookie',
    `new_api_refresh=${account.refreshToken}; Path=/api/user/auth; HttpOnly; Secure; SameSite=Strict`,
  );
  respondAuthTest(response, {
    access_token: accessToken(account),
    token_type: 'Bearer',
    access_expires_at: account.malformedLogin
      ? 'invalid'
      : Math.floor((Date.now() + account.loginExpiresInMs) / 1000),
    session: { sid: account.sid, expires_at: Math.floor(Date.now() / 1000) + 2592000 },
    user: {
      ...safeAuthTestUser(account),
      management_token: 'oneaster-e2e-private-management',
      password: account.password,
    },
  });
}
