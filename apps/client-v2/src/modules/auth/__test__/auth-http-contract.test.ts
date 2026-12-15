import { expect, test } from 'vitest';
import {
  authErrorHttpStatus,
  projectAuthHttpError,
  restoreAuthEnvelope,
} from '../auth-http-contract';

const validSession = {
  user: { id: '42', username: 'alice', displayName: 'Alice', issuer: 'oneaster' },
  accessExpiresAt: 1_700_000_000,
  sessionExpiresAt: 1_700_086_400,
};

test('restoreAuthEnvelope parses valid null, session, and error envelopes', () => {
  expect(restoreAuthEnvelope.safeParse({ ok: true, data: null })).toEqual({
    success: true,
    data: { ok: true, data: null },
  });
  expect(restoreAuthEnvelope.safeParse({ ok: true, data: validSession })).toEqual({
    success: true,
    data: { ok: true, data: validSession },
  });
  expect(
    restoreAuthEnvelope.safeParse({
      ok: false,
      error: {
        kind: 'rate-limited',
        httpStatus: 429,
        upstreamCode: 'TOO_MANY',
        retryAfterSeconds: 30,
        field: 'username',
      },
    }),
  ).toEqual({
    success: true,
    data: {
      ok: false,
      error: {
        kind: 'rate-limited',
        httpStatus: 429,
        upstreamCode: 'TOO_MANY',
        retryAfterSeconds: 30,
        field: 'username',
      },
    },
  });
});

test('restoreAuthEnvelope rejects malformed sessions, out-of-range fields, and unknown kinds', () => {
  for (const invalid of [
    null,
    { ok: 'yes' },
    { ok: true, data: { ...validSession, accessExpiresAt: 2_000_000_000 } },
    { ok: true, data: { ...validSession, user: { ...validSession.user, id: '0123' } } },
    { ok: false, error: { kind: 'unknown' } },
    { ok: false, error: { kind: 'validation', httpStatus: 200 } },
    { ok: false, error: { kind: 'validation', field: 'email' } },
    { ok: false, error: { kind: 'validation', retryAfterSeconds: 99_999 } },
    { ok: false, error: { kind: 'validation', upstreamCode: 123 } },
  ]) {
    expect(restoreAuthEnvelope.safeParse(invalid)).toEqual({ success: false });
  }
});

test('authErrorHttpStatus and projectAuthHttpError normalize error statuses and fields', () => {
  expect(authErrorHttpStatus({ kind: 'unauthenticated' })).toBe(401);
  expect(authErrorHttpStatus({ kind: 'business', httpStatus: 503 })).toBe(503);
  expect(authErrorHttpStatus({ kind: 'business', httpStatus: 200 })).toBe(502);
  expect(projectAuthHttpError({ kind: 'forbidden', field: 'password' })).toEqual({
    kind: 'forbidden',
    httpStatus: undefined,
    upstreamCode: undefined,
    retryAfterSeconds: undefined,
    field: 'password',
  });
});
