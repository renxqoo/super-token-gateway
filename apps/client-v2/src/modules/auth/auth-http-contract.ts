import type { AuthError, AuthErrorKind, AuthSession } from './auth-contract';
import { isAccountId, isRecord } from '../../lib/validation';

export const authServerTimeHeader = 'X-OneAster-Server-Time';

const errorStatuses = {
  validation: 400,
  business: 502,
  unauthenticated: 401,
  forbidden: 403,
  'rate-limited': 429,
  timeout: 504,
  network: 503,
  'invalid-response': 502,
  configuration: 503,
  'verification-required': 502,
  'session-changed': 403,
  unsupported: 502,
  aborted: 502,
} satisfies Record<AuthErrorKind, number>;

const authErrorKinds: ReadonlyMap<string, AuthErrorKind> = new Map<string, AuthErrorKind>([
  ['validation', 'validation'],
  ['business', 'business'],
  ['unauthenticated', 'unauthenticated'],
  ['forbidden', 'forbidden'],
  ['rate-limited', 'rate-limited'],
  ['timeout', 'timeout'],
  ['network', 'network'],
  ['invalid-response', 'invalid-response'],
  ['configuration', 'configuration'],
  ['verification-required', 'verification-required'],
  ['session-changed', 'session-changed'],
  ['unsupported', 'unsupported'],
  ['aborted', 'aborted'],
]);
const authErrorFields: ReadonlyMap<string, NonNullable<AuthError['field']>> = new Map([
  ['username', 'username'],
  ['password', 'password'],
  ['turnstile', 'turnstile'],
]);

export type RestoreAuthEnvelope =
  | { ok: true; data: AuthSession | null }
  | { ok: false; error: AuthError };

function isIntInRange(value: unknown, min: number, max: number): value is number {
  return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max;
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0;
}

function parseOptionalField(
  value: unknown,
): { ok: true; value?: AuthError['field'] } | { ok: false } {
  if (value === undefined) return { ok: true };
  const resolved = typeof value === 'string' ? authErrorFields.get(value) : undefined;
  return resolved ? { ok: true, value: resolved } : { ok: false };
}

function parseAuthError(value: unknown): AuthError | null {
  if (!isRecord(value)) return null;
  const kind = typeof value.kind === 'string' ? authErrorKinds.get(value.kind) : undefined;
  if (!kind) return null;
  const { httpStatus, upstreamCode, retryAfterSeconds } = value;
  const field = parseOptionalField(value.field);
  if (
    !field.ok ||
    (httpStatus !== undefined && !isIntInRange(httpStatus, 400, 599)) ||
    (upstreamCode !== undefined && typeof upstreamCode !== 'string') ||
    (retryAfterSeconds !== undefined && !isIntInRange(retryAfterSeconds, 0, 86_400))
  )
    return null;
  return {
    kind,
    ...(httpStatus === undefined ? {} : { httpStatus }),
    ...(upstreamCode === undefined ? {} : { upstreamCode }),
    ...(retryAfterSeconds === undefined ? {} : { retryAfterSeconds }),
    ...(field.value === undefined ? {} : { field: field.value }),
  };
}

function parsePublicUser(value: unknown) {
  if (!isRecord(value)) return null;
  const { id, username, displayName, issuer } = value;
  if (
    !isAccountId(id) ||
    !isNonEmptyString(username) ||
    typeof displayName !== 'string' ||
    !isNonEmptyString(issuer)
  )
    return null;
  return { id, username, displayName, issuer };
}

function parsePublicSession(value: unknown): AuthSession | null {
  if (!isRecord(value)) return null;
  const user = parsePublicUser(value.user);
  const { accessExpiresAt, sessionExpiresAt } = value;
  if (
    !user ||
    !isIntInRange(accessExpiresAt, 1, Number.MAX_SAFE_INTEGER) ||
    !isIntInRange(sessionExpiresAt, 1, Number.MAX_SAFE_INTEGER) ||
    accessExpiresAt > sessionExpiresAt
  )
    return null;
  return { user, accessExpiresAt, sessionExpiresAt };
}

export const restoreAuthEnvelope = {
  safeParse(value: unknown): { success: true; data: RestoreAuthEnvelope } | { success: false } {
    if (!isRecord(value) || typeof value.ok !== 'boolean') return { success: false };
    if (value.ok) {
      if (value.data === null) return { success: true, data: { ok: true, data: null } };
      const session = parsePublicSession(value.data);
      return session ? { success: true, data: { ok: true, data: session } } : { success: false };
    }
    const error = parseAuthError(value.error);
    return error ? { success: true, data: { ok: false, error } } : { success: false };
  },
};

export function projectAuthHttpError({
  kind,
  httpStatus,
  upstreamCode,
  retryAfterSeconds,
  field,
}: AuthError): AuthError {
  return { kind, httpStatus, upstreamCode, retryAfterSeconds, field };
}

export function authErrorHttpStatus(error: AuthError) {
  const status = error.httpStatus ?? 0;
  return Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : errorStatuses[error.kind];
}
