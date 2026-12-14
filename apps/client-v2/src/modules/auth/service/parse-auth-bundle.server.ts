import 'server-only';
import type { AuthResult, AuthSession } from '../auth-contract';
import type { AuthRequestSession, AuthUpstreamResponse } from './create-auth-request.server';
import { isControlFreeString, isRecord } from '../../../lib/validation';
import { readAuthUser } from './auth-value-guards.server';

export type AuthTokenBundle = AuthSession & AuthRequestSession;

function parseTimestampMs(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value > 1e12 ? Math.trunc(value) : Math.trunc(value * 1000);
  }
  if (typeof value === 'string' && value.trim()) {
    const parsed = Date.parse(value);
    return Number.isFinite(parsed) ? parsed : null;
  }
  return null;
}

export function parseAuthBundle(
  response: AuthUpstreamResponse,
  now: number,
): AuthResult<AuthTokenBundle> {
  const value = response.data;
  if (!isRecord(value)) return { ok: false, error: { kind: 'invalid-response' } };
  const user = readAuthUser(value.user);
  if (!user) return { ok: false, error: { kind: 'invalid-response' } };
  const accessToken = value.access_token;
  const refreshToken = value.refresh_token;
  const sid = value.session_id;
  const accessExpiresAt = parseTimestampMs(value.expires_at);
  const sessionExpiresAt = parseTimestampMs(value.refresh_expires_at ?? value.expires_at);
  if (
    !isControlFreeString(accessToken, 4096) ||
    !/^[\w.-]+$/.test(accessToken) ||
    !isControlFreeString(refreshToken, 512) ||
    !/^[\w.-]+$/.test(refreshToken) ||
    !isControlFreeString(sid, 128) ||
    !/^[\w-]+$/.test(sid) ||
    accessExpiresAt === null ||
    sessionExpiresAt === null ||
    accessExpiresAt <= now ||
    sessionExpiresAt <= now
  ) {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  return {
    ok: true,
    data: {
      accessToken,
      refreshToken,
      sid,
      accessExpiresAt: Math.min(accessExpiresAt, sessionExpiresAt),
      sessionExpiresAt,
      user,
    },
  };
}

export function parsePasswordRotation(
  response: AuthUpstreamResponse,
  now: number,
  session: AuthTokenBundle,
) {
  const parsed = parseAuthBundle(response, now);
  return parsed.ok && parsed.data.sid === session.sid ? parsed.data : null;
}
