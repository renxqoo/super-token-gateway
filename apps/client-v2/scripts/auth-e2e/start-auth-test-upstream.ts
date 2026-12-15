import { createServer } from 'node:https';
import type { ServerOptions } from 'node:https';
import type { AuthTestState } from './auth-test-types';
import { dispatchAuthUpstream } from './dispatch-auth-upstream';
import { listenAuthTestServer } from './listen-auth-test-server';
import { respondAuthTest } from './respond-auth-test';

export async function startAuthTestUpstream(
  state: AuthTestState,
  tls: ServerOptions,
  actualOrigin?: string,
) {
  const server = createServer(tls, (request, response) => {
    if (request.url?.startsWith('/gateway-test/'))
      request.url = request.url.slice('/gateway-test'.length);
    if (request.headers.origin && request.headers.origin !== actualOrigin) {
      respondAuthTest(response, null, 403);
      return;
    }
    const path = new URL(request.url ?? '/', 'https://localhost').pathname;
    if (
      (path === '/api/user/auth/refresh' || path === '/api/user/auth/logout') &&
      request.headers.origin !== actualOrigin
    ) {
      respondAuthTest(response, null, 403);
      return;
    }
    void dispatchAuthUpstream(request, response, state).catch(() =>
      respondAuthTest(response, null, 500),
    );
  });
  return listenAuthTestServer(server);
}
