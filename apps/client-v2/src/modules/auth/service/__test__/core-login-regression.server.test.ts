import { expect, test } from 'vitest';
import { createAuthService } from '../create-auth-service.server';
import { readAuthConfig } from '../read-auth-config.server';
import {
  environment,
  bundle,
  makeJar,
  now,
  fetchUrl,
  response,
  status,
  user,
} from '../../testing/auth-fixtures.server';

test('native login succeeds without using retired Core endpoints', async () => {
  const requests: string[] = [];
  const fetcher: typeof fetch = (input) => {
    const path = new URL(fetchUrl(input)).pathname;
    requests.push(path);
    if (path === '/api/status') return Promise.resolve(response(status));
    if (path === '/api/user/login/encryption-key')
      return Promise.resolve(response({ enabled: false }));
    if (path === '/api/user/login') return Promise.resolve(bundle());
    if (path === '/api/user/self') return Promise.resolve(response(user));
    return Promise.resolve(response(null, { status: 404 }));
  };
  const auth = createAuthService(readAuthConfig(environment), {
    fetch: fetcher,
    clock: () => now,
    requestHeaders: new Headers({ 'x-oneaster-client-ip': '203.0.113.7' }),
  });
  expect(
    await auth.login({ username: 'aster', password: 'password' }, makeJar().jar),
  ).toMatchObject({ ok: true, data: { user: { id: '7' } } });
  expect(requests).toEqual([
    '/api/status',
    '/api/user/login/encryption-key',
    '/api/user/login',
    '/api/user/self',
  ]);
});
