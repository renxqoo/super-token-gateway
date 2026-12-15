import 'server-only';
import { readGatewayBaseURL } from '../../../lib/gateway-url';
import { Buffer } from 'node:buffer';
import type { AuthConfig, AuthConfiguration } from './auth-server-types';

const developmentHttpHosts = new Set(['localhost', '127.0.0.1', '[::1]']);
const sessionKeyBytes = 32;
const sessionKeyTextLength = Math.ceil((sessionKeyBytes * 8) / 6);
const maxSessionKeys = 3;
const authTimeoutLimitMs = 10_000;

function parseOrigin(raw: string | undefined, production: boolean, upstream = false) {
  if (!raw) return null;
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash || url.pathname !== '/') return null;
    if (
      url.protocol !== 'https:' &&
      ((production && !upstream) ||
        url.protocol !== 'http:' ||
        !developmentHttpHosts.has(url.hostname))
    )
      return null;
    return url.origin;
  } catch {
    return null;
  }
}

function readSessionKeys(value: string | undefined) {
  const entries = value?.split(',') ?? [];
  if (entries.length === 0 || entries.length > maxSessionKeys) return null;
  const keys: AuthConfig['keys'][number][] = [];
  const ids = new Set<string>();
  for (const entry of entries) {
    const [id, encoded, extra] = entry.split(':');
    if (
      !id ||
      !encoded ||
      extra !== undefined ||
      !/^[\w-]{1,32}$/.test(id) ||
      ids.has(id) ||
      encoded.length !== sessionKeyTextLength
    )
      return null;
    const bytes = Buffer.from(encoded, 'base64url');
    if (bytes.length !== sessionKeyBytes || bytes.toString('base64url') !== encoded) return null;
    ids.add(id);
    keys.push({ id, bytes: new Uint8Array(bytes) });
  }
  return keys;
}

function readTimeout(value: string | undefined) {
  if (value === undefined) return authTimeoutLimitMs;
  const timeout = Number(value);
  return /^\d+$/.test(value) &&
    Number.isInteger(timeout) &&
    timeout >= 1 &&
    timeout <= authTimeoutLimitMs
    ? timeout
    : null;
}

function readClientIpHeader(value: string | undefined) {
  return value && /^[a-z0-9][a-z0-9-]{0,127}$/i.test(value) ? value.toLowerCase() : null;
}

export function readAuthConfig(
  environment: Record<string, string | undefined> = process.env,
): AuthConfiguration {
  const production = environment.NODE_ENV === 'production';
  const cookieName = production ? '__Host-oneaster-session' : 'oneaster-session';
  const upstreamUrl = readGatewayBaseURL(
    environment.CONSOLE_API_ORIGIN ?? environment.ONEASTER_API_ORIGIN,
  );
  const appOrigin = parseOrigin(
    environment.CONSOLE_APP_ORIGIN ?? environment.ONEASTER_APP_ORIGIN,
    production,
  );
  const keys = readSessionKeys(
    environment.CONSOLE_SESSION_KEYS ?? environment.ONEASTER_SESSION_KEYS,
  );
  const timeoutMs = readTimeout(environment.ONEASTER_AUTH_TIMEOUT_MS);
  const clientIpHeader = readClientIpHeader(
    environment.ONEASTER_CLIENT_IP_HEADER ?? 'x-forwarded-for',
  );
  const turnstile = readTurnstileSettings(environment);
  if (!turnstile.ok)
    return {
      ok: false,
      error: { kind: 'configuration' },
      cookieName,
      invalidFields: turnstile.invalidFields,
    };
  if (!upstreamUrl || !appOrigin || !keys || timeoutMs === null || !clientIpHeader)
    return invalidConfiguration(cookieName, {
      ONEASTER_API_ORIGIN: upstreamUrl,
      ONEASTER_APP_ORIGIN: appOrigin,
      ONEASTER_SESSION_KEYS: keys,
      ONEASTER_AUTH_TIMEOUT_MS: timeoutMs,
      ONEASTER_CLIENT_IP_HEADER: clientIpHeader,
    });
  return {
    ok: true,
    data: {
      upstreamUrl,
      appOrigin,
      cookieName,
      secure: production || appOrigin.startsWith('https:'),
      timeoutMs,
      clientIpHeader,
      keys,
      ...(turnstile.data ? { turnstile: turnstile.data } : {}),
    },
  };
}

function validTurnstileKey(value: string | undefined): value is string {
  return typeof value === 'string' && /^[\x21-\x7e]{1,2048}$/.test(value);
}

function readTurnstileSettings(environment: Record<string, string | undefined>) {
  const enabled = environment.TURNSTILE_ENABLED ?? 'false';
  if (!['true', 'false'].includes(enabled))
    return { ok: false, invalidFields: ['TURNSTILE_ENABLED'] } as const;
  if (enabled === 'false') return { ok: true, data: undefined } as const;
  const siteKey = environment.TURNSTILE_SITE_KEY?.trim();
  const secretKey = environment.TURNSTILE_SECRET_KEY?.trim();
  if (!validTurnstileKey(siteKey) || !validTurnstileKey(secretKey))
    return {
      ok: false,
      invalidFields: [
        ...(!validTurnstileKey(siteKey) ? ['TURNSTILE_SITE_KEY'] : []),
        ...(!validTurnstileKey(secretKey) ? ['TURNSTILE_SECRET_KEY'] : []),
      ],
    } as const;
  return { ok: true, data: { siteKey, secretKey } } as const;
}

function invalidConfiguration(
  cookieName: string,
  fields: Record<string, unknown>,
): AuthConfiguration {
  return {
    ok: false,
    error: { kind: 'configuration' },
    cookieName,
    invalidFields: Object.entries(fields)
      .filter(([, value]) => !value)
      .map(([field]) => field),
  };
}
