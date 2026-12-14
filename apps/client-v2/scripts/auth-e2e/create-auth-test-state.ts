import { randomBytes, randomUUID } from 'node:crypto';
import type { AuthTestAccount, AuthTestState } from './auth-test-types';

export function createAuthTestState(): AuthTestState {
  return {
    accounts: new Map(),
    registrationCodes: new Map(),
    loginProxyToken: randomBytes(32).toString('base64url'),
    publicQuotesDelayed: false,
    authStatusByAgent: new Map(),
  };
}

export function createAuthTestAccount(username: string, id: string): AuthTestAccount {
  const sid = randomBytes(16).toString('hex');
  return {
    username,
    password: 'local-browser-password',
    id,
    token: `eyJhbGciOiJIUzI1NiJ9.${Buffer.from(JSON.stringify({ sub: id, sid })).toString('base64url')}.${randomBytes(32).toString('base64url')}`,
    sid,
    refreshToken: `${sid}.${randomUUID()}`,
    previousRefreshToken: null,
    refreshedAt: 0,
    revoked: false,
    self: 'success',
    logout: 'success',
    malformedLogin: false,
    loginExpiresInMs: 900000,
    loginCount: 0,
    refreshCount: 0,
    selfCount: 0,
    logoutCount: 0,
  };
}

export function accessToken(account: AuthTestAccount) {
  return account.token;
}

export function safeAuthTestUser(account: AuthTestAccount) {
  return {
    id: Number(account.id),
    username: account.username,
    display_name: account.username,
    role: account.role ?? 1,
    status: 1,
    group: 'default',
  };
}

export function authStatusProbe(state: AuthTestState, userAgent: string | undefined) {
  const key = userAgent ?? '';
  const previous = state.authStatusByAgent.get(key);
  if (previous) return previous;
  const probe = { unavailable: false, reads: 0 };
  state.authStatusByAgent.set(key, probe);
  return probe;
}
