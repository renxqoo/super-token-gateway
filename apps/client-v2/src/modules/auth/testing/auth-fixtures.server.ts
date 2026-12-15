import { Buffer } from 'node:buffer';
import type { AuthTokenBundle } from '../service/parse-auth-bundle.server';
import { vi } from 'vitest';
import type { AuthCookieJar, AuthCookieOptions } from '../service/auth-server-types';

export const now = 1_800_000_000_000;
export const environment = {
  NODE_ENV: 'test',
  ONEASTER_API_ORIGIN: 'http://127.0.0.1:9811',
  ONEASTER_LOGIN_PROXY_TOKEN: 'oneaster-test-login-proxy-token-0123456789',
  ONEASTER_APP_ORIGIN: 'http://localhost:4187',
  ONEASTER_CLIENT_IP_HEADER: 'x-oneaster-client-ip',
  ONEASTER_SESSION_KEYS: `primary:${Buffer.alloc(32, 7).toString('base64url')}`,
};
export const status = {
  register_enabled: false,
  password_register_enabled: false,
  password_login_enabled: true,
  password_login_encryption_enabled: false,
  email_verification: false,
  turnstile_check: false,
};
export const issuer = environment.ONEASTER_API_ORIGIN;
export const user = {
  issuer,
  id: '7',
  username: 'aster',
  admin: false,
  password: 'never-forward',
  token: 'never-forward',
};
export const session: AuthTokenBundle = {
  accessToken: 'header.payload.signature',
  refreshToken: 'sid.secret',
  sid: 'sid',
  accessExpiresAt: now + 900_000,
  sessionExpiresAt: now + 2_592_000_000,
  user: { id: '7', username: 'aster', displayName: 'aster', issuer },
};

export function makeJar(initial: { name: string; value: string }[] = []) {
  let entries = initial;
  const calls: { name: string; value: string; options: AuthCookieOptions }[] = [];
  const jar: AuthCookieJar = {
    getAll: (name) => entries.filter((entry) => entry.name === name),
    set: (name, value, options) => {
      calls.push({ name, value, options });
      entries = entries.filter((entry) => entry.name !== name);
      if (value) entries.push({ name, value });
    },
  };
  return { jar, calls };
}

export function response(
  data: unknown = null,
  options: {
    status?: number;
    code?: string;
    success?: boolean;
    headers?: Record<string, string>;
    message?: string;
  } = {},
) {
  const result = new Response(
    JSON.stringify({
      success: options.success ?? (options.status === undefined || options.status < 400),
      data,
      ...(!(options.success ?? (options.status === undefined || options.status < 400)) ||
      options.code ||
      options.message
        ? {
            code: options.code ?? 'TEST_ERROR',
            message: options.message ?? 'Request failed',
          }
        : {}),
    }),
    {
      status: options.status ?? 200,
      headers: { 'content-type': 'application/json', ...options.headers },
    },
  );
  const cookie = new Headers(options.headers).get('set-cookie');
  if (cookie) result.headers.set('set-cookie', cookie);
  return result;
}

export function bundle(overrides: Record<string, unknown> = {}) {
  return response(
    {
      access_token: session.accessToken,
      token_type: 'Bearer',
      access_expires_at: session.accessExpiresAt / 1000,
      session: { sid: session.sid, expires_at: session.sessionExpiresAt / 1000 },
      user,
      ...overrides,
    },
    {
      headers: {
        'set-cookie': `new_api_refresh=${session.refreshToken}; Path=/api/user/auth; HttpOnly; SameSite=Strict`,
      },
    },
  );
}

export function queueFetch(...responses: (Response | Error | (() => Response))[]) {
  return vi.fn<typeof fetch>().mockImplementation(() => {
    const next = responses.shift();
    if (next instanceof Error) return Promise.reject(next);
    if (typeof next === 'function') return Promise.resolve(next());
    if (!next) return Promise.reject(new Error('Unexpected request'));
    return Promise.resolve(next);
  });
}

export function fetchUrl(value: Parameters<typeof fetch>[0]) {
  return value instanceof Request ? value.url : value.toString();
}

export function fetchBody(value: RequestInit['body']) {
  if (typeof value !== 'string') throw new Error('Expected JSON body');
  return value;
}

export const accountProof = [
  'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',
  Buffer.from(
    JSON.stringify({
      iss: 'new-api',
      aud: ['account-security'],
      sub: '7',
      jti: 'f'.repeat(43),
      sid: '00000000-0000-0000-0000-000000000007',
      user_auth_version: 11,
      session_version: 9,
      scope: 'account.binding.bind',
      context_hash: 'a'.repeat(64),
      method: 'password',
      iat: now / 1000,
      nbf: now / 1000,
      exp: now / 1000 + 120,
    }),
  ).toString('base64url'),
  's'.repeat(43),
].join('.');
