import 'server-only';
import type { AuthTokenBundle } from './parse-auth-bundle.server';
import { Buffer } from 'node:buffer';
import { readGatewayBaseURL } from '../../../lib/gateway-url';
import type { AuthResult } from '../auth-contract';
import type { AuthConfig, AuthCookieJar, AuthSessionCookie } from './auth-server-types';
import { isControlFreeString, isRecord } from '../../../lib/validation';
import { readAuthUser } from './auth-value-guards.server';

interface CookieRuntime {
  config: AuthConfig;
  clock: () => number;
  purpose: string;
}

function isSealedSession(value: unknown): value is AuthTokenBundle {
  if (!isRecord(value) || !isRecord(value.user)) return false;
  const user = readAuthUser({
    id: value.user.id,
    username: value.user.username,
  });
  return (
    !!user &&
    typeof value.user.issuer === 'string' &&
    readGatewayBaseURL(value.user.issuer) === value.user.issuer &&
    isControlFreeString(value.refreshToken, 512) &&
    /^[\w.-]+$/.test(value.refreshToken) &&
    isControlFreeString(value.sid, 128) &&
    /^[\w-]+$/.test(value.sid) &&
    isControlFreeString(value.accessToken, 4096) &&
    /^[\w.-]+$/.test(value.accessToken) &&
    Number.isSafeInteger(value.accessExpiresAt) &&
    Number.isSafeInteger(value.sessionExpiresAt) &&
    Number(value.accessExpiresAt) <= Number(value.sessionExpiresAt)
  );
}

function additionalData({ config, purpose }: CookieRuntime, id: string) {
  return new TextEncoder().encode(
    `oneaster-auth-${purpose}:${config.appOrigin}:${config.upstreamUrl}:${id}`,
  );
}

function cookieOptions(runtime: CookieRuntime, expiresAt: number) {
  return {
    httpOnly: true,
    secure: runtime.config.secure,
    sameSite: 'lax' as const,
    path: '/' as const,
    maxAge: Math.max(0, Math.floor((expiresAt - runtime.clock()) / 1000)),
    expires: new Date(expiresAt),
  };
}

async function readCookie<T>(
  runtime: CookieRuntime,
  jar: AuthCookieJar,
  { parse, expiresAt }: { parse: (value: unknown) => T | null; expiresAt: (value: T) => number },
): Promise<AuthResult<T | null>> {
  const { config, clock } = runtime;
  const entries = jar.getAll(config.cookieName);
  if (entries.length === 0) return { ok: true, data: null };
  if (entries.length !== 1 || entries[0].value.length > 3800)
    return { ok: false, error: { kind: 'unauthenticated' } };
  const [id, nonceText, sealedText, extra] = entries[0].value.split('.');
  const key = config.keys.find((candidate) => candidate.id === id);
  if (
    !key ||
    extra !== undefined ||
    !nonceText ||
    !sealedText ||
    !/^[\w-]{16}$/.test(nonceText) ||
    !/^[\w-]+$/.test(sealedText)
  )
    return { ok: false, error: { kind: 'unauthenticated' } };
  try {
    const aes = await crypto.subtle.importKey('raw', new Uint8Array(key.bytes), 'AES-GCM', false, [
      'decrypt',
    ]);
    const plaintext = await crypto.subtle.decrypt(
      {
        name: 'AES-GCM',
        iv: new Uint8Array(Buffer.from(nonceText, 'base64url')),
        additionalData: additionalData(runtime, id),
      },
      aes,
      Buffer.from(sealedText, 'base64url'),
    );
    const value = parse(JSON.parse(new TextDecoder().decode(plaintext)));
    if (value === null || expiresAt(value) <= clock())
      return { ok: false, error: { kind: 'unauthenticated' } };
    return { ok: true, data: value };
  } catch {
    return { ok: false, error: { kind: 'unauthenticated' } };
  }
}

async function writeCookie(
  runtime: CookieRuntime,
  jar: AuthCookieJar,
  { payload, expiresAt }: { payload: unknown; expiresAt: number },
): Promise<AuthResult<null>> {
  try {
    const { config } = runtime;
    const [key] = config.keys;
    const aes = await crypto.subtle.importKey('raw', new Uint8Array(key.bytes), 'AES-GCM', false, [
      'encrypt',
    ]);
    const nonce = crypto.getRandomValues(new Uint8Array(12));
    const sealed = await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, additionalData: additionalData(runtime, key.id) },
      aes,
      new TextEncoder().encode(JSON.stringify(payload)),
    );
    const value = [
      key.id,
      Buffer.from(nonce).toString('base64url'),
      Buffer.from(sealed).toString('base64url'),
    ].join('.');
    if (value.length > 3800) return { ok: false, error: { kind: 'invalid-response' } };
    const options = cookieOptions(runtime, expiresAt);
    if (options.maxAge === 0) return { ok: false, error: { kind: 'unauthenticated' } };
    jar.set(config.cookieName, value, options);
    return { ok: true, data: null };
  } catch {
    return { ok: false, error: { kind: 'configuration' } };
  }
}

export function createSealedAuthCookie<T>(
  runtime: CookieRuntime,
  parse: (value: unknown) => T | null,
  expiresAt: (value: T) => number,
) {
  return {
    read: (jar: AuthCookieJar) => readCookie(runtime, jar, { parse, expiresAt }),
    write: (jar: AuthCookieJar, value: T) =>
      writeCookie(runtime, jar, { payload: value, expiresAt: expiresAt(value) }),
    clear: (jar: AuthCookieJar) => {
      jar.set(runtime.config.cookieName, '', cookieOptions(runtime, 0));
    },
  };
}

export function createSessionCookie(config: AuthConfig, clock: () => number): AuthSessionCookie {
  const cookie = createSealedAuthCookie(
    { config, clock, purpose: 'session' },
    (value) => (isSealedSession(value) ? value : null),
    (value) => value.sessionExpiresAt,
  );
  return {
    async read(jar) {
      const login = await cookie.read(jar);
      if (!login.ok || !login.data) return login;
      const refreshCookie = await getRefreshCookie(jar, config, clock);
      const refreshed = await refreshCookie?.read(jar);
      return refreshed?.ok && refreshed.data ? refreshed : login;
    },
    async write(jar, session) {
      const refreshCookie = await getRefreshCookie(jar, config, clock);
      const result = await cookie.write(jar, sessionPayload(session));
      if (result.ok) refreshCookie?.clearIfPresent();
      return result;
    },
    async renew(jar, session) {
      const refreshCookie = await getRefreshCookie(jar, config, clock);
      return refreshCookie
        ? refreshCookie.write(jar, sessionPayload(session))
        : { ok: false, error: { kind: 'unauthenticated' } };
    },
    async clear(jar) {
      const refreshCookie = await getRefreshCookie(jar, config, clock);
      refreshCookie?.clearIfPresent();
      cookie.clear(jar);
    },
  };
}

async function getRefreshCookie(jar: AuthCookieJar, config: AuthConfig, clock: () => number) {
  const [login] = jar.getAll(config.cookieName);
  if (!login || login.value.length > 3800) return null;
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(login.value));
  const slot = Buffer.from(digest).toString('base64url').slice(0, 22);
  const cookieName = `${config.cookieName}-refresh-${slot}`;
  const cookie = createSealedAuthCookie(
    { config: { ...config, cookieName }, clock, purpose: `session-refresh-${slot}` },
    (value) => (isSealedSession(value) ? value : null),
    (value) => value.sessionExpiresAt,
  );
  return {
    ...cookie,
    clearIfPresent: () => {
      if (jar.getAll(cookieName).length > 0) cookie.clear(jar);
    },
  };
}

function sessionPayload(session: AuthTokenBundle): AuthTokenBundle {
  return {
    accessToken: session.accessToken,
    refreshToken: session.refreshToken,
    sid: session.sid,
    accessExpiresAt: session.accessExpiresAt,
    sessionExpiresAt: session.sessionExpiresAt,
    user: session.user,
  };
}
