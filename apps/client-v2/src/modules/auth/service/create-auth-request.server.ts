import { createDeadline } from '../../../lib/async';
import 'server-only';
import { gatewayURL } from '../../../lib/gateway-url';
import type { AuthError, AuthResult } from '../auth-contract';
import { hasControlCharacters, isRecord } from '../../../lib/validation';

export interface AuthRequestConfig {
  upstreamUrl: string;
  origin?: string;
  userAgent?: string;
  referer?: string;
  timeoutMs: number;
  clientIp: string;
  locale?: string;
}

export interface AuthRequestSession {
  accessToken: string;
  refreshToken: string;
  sid: string;
}

export type AuthEndpoint =
  | 'status'
  | 'login'
  | 'register'
  | 'registration-email-code'
  | 'self'
  | 'update-profile'
  | 'logout'
  | 'refresh'
  | 'password-update'
  | 'set-password'
  | 'password-reset-request'
  | 'password-reset-confirm'
  | 'sessions'
  | 'revoke-session'
  | 'oauth-identities'
  | 'github-start'
  | 'github-callback'
  | 'github-unbind'
  | 'google-start'
  | 'google-callback'
  | 'google-unbind'
  | 'user-invitation-preview'
  | 'user-invitation-accept';

export interface AuthUpstreamResponse {
  data: unknown;
  headers: Headers;
  status: number;
}

export type AuthRequestResult = AuthResult<AuthUpstreamResponse>;

export interface AuthRequestInput {
  endpoint: AuthEndpoint;
  signal?: AbortSignal;
  body?: Record<string, unknown>;
  query?: Record<string, string>;
  pathParam?: string;
  session?: AuthRequestSession;
}

export type AuthRequest = (input: AuthRequestInput) => Promise<AuthRequestResult>;

const endpoints: Record<
  AuthEndpoint,
  { path: string; method: 'GET' | 'POST' | 'PATCH' | 'DELETE' }
> = {
  status: { path: '/api/v1/meta', method: 'GET' },
  login: { path: '/api/v1/auth/login', method: 'POST' },
  register: { path: '/api/v1/auth/register', method: 'POST' },
  'registration-email-code': { path: '/api/v1/auth/register/email-code', method: 'POST' },
  self: { path: '/api/v1/auth/me', method: 'GET' },
  'update-profile': { path: '/api/v1/auth/me', method: 'PATCH' },
  logout: { path: '/api/v1/auth/logout', method: 'POST' },
  refresh: { path: '/api/v1/auth/refresh', method: 'POST' },
  'password-update': { path: '/api/v1/auth/change-password', method: 'POST' },
  'set-password': { path: '/api/v1/auth/set-password', method: 'POST' },
  'password-reset-request': { path: '/api/v1/auth/password-reset/request', method: 'POST' },
  'password-reset-confirm': { path: '/api/v1/auth/password-reset/confirm', method: 'POST' },
  sessions: { path: '/api/v1/auth/sessions', method: 'GET' },
  'revoke-session': { path: '/api/v1/auth/sessions', method: 'DELETE' },
  'oauth-identities': { path: '/api/v1/auth/oauth/identities', method: 'GET' },
  'github-start': { path: '/api/v1/auth/oauth/github/start', method: 'POST' },
  'github-callback': { path: '/api/v1/auth/oauth/github/callback', method: 'POST' },
  'github-unbind': { path: '/api/v1/auth/oauth/github', method: 'DELETE' },
  'google-start': { path: '/api/v1/auth/oauth/google/start', method: 'POST' },
  'google-callback': { path: '/api/v1/auth/oauth/google/callback', method: 'POST' },
  'google-unbind': { path: '/api/v1/auth/oauth/google', method: 'DELETE' },
  'user-invitation-preview': { path: '/api/v1/auth/user-invitations/preview', method: 'POST' },
  'user-invitation-accept': { path: '/api/v1/auth/user-invitations/accept', method: 'POST' },
};

export function createAuthRequest(
  config: AuthRequestConfig,
  fetcher: typeof globalThis.fetch,
  clock: () => number,
): AuthRequest {
  return async (input) => {
    if (input.signal?.aborted) return { ok: false, error: { kind: 'aborted' } };
    const route = endpoints[input.endpoint];
    const lifetime = createDeadline(config.timeoutMs, { signal: input.signal });
    try {
      const path = input.pathParam
        ? `${route.path}/${encodeURIComponent(input.pathParam)}`
        : route.path;
      const url = gatewayURL(config.upstreamUrl, path);
      for (const [key, value] of Object.entries(input.query ?? {})) {
        url.searchParams.set(key, value);
      }
      const response = await fetcher(url, {
        method: route.method,
        headers: createRequestHeaders(config, input),
        body: input.body ? JSON.stringify(input.body) : undefined,
        cache: 'no-store',
        redirect: 'manual',
        signal: lifetime.signal,
      });
      const result = await readResponse(response, lifetime.signal, {
        clock,
        endpoint: input.endpoint,
      });
      if (input.signal?.aborted) return { ok: false, error: { kind: 'aborted' } };
      return result;
    } catch (error) {
      return { ok: false, error: requestError(error, lifetime.signal, input.signal) };
    } finally {
      lifetime.dispose();
    }
  };
}

function createRequestHeaders(config: AuthRequestConfig, input: AuthRequestInput) {
  const headers = new Headers({
    Accept: 'application/json',
    'Content-Type': 'application/json',
    'X-Forwarded-For': config.clientIp,
    'X-Real-IP': config.clientIp,
    ...(config.locale ? { 'Accept-Language': config.locale } : {}),
  });
  if (config.origin) headers.set('Origin', config.origin);
  if (config.referer) headers.set('Referer', config.referer);
  if (config.userAgent) headers.set('User-Agent', config.userAgent);
  if (input.session && input.endpoint !== 'refresh') {
    headers.set('Authorization', `Bearer ${input.session.accessToken}`);
  }
  return headers;
}

function requestError(error: unknown, signal: AbortSignal, caller?: AbortSignal): AuthError {
  if (caller?.aborted) return { kind: 'aborted' };
  if (signal.aborted) return { kind: 'timeout' };
  if (
    error instanceof SyntaxError ||
    (error instanceof TypeError && /encoded data|encoding/i.test(error.message))
  )
    return { kind: 'invalid-response' };
  return { kind: 'network' };
}

async function readResponse(
  response: Response,
  signal: AbortSignal,
  context: { clock: () => number; endpoint: AuthEndpoint },
): Promise<AuthRequestResult> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  const body = await readAuthBody(response, signal).catch(() => null);
  if (!response.ok) {
    return { ok: false, error: readConsoleAuthError(response, body, context) };
  }
  if (body === null) {
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  return {
    ok: true,
    data: { data: body, headers: response.headers, status: response.status },
  };
}

async function readAuthBody(
  response: Response,
  signal: AbortSignal,
): Promise<Record<string, unknown> | null> {
  const length = response.headers.get('content-length');
  if (
    (length && Number(length) > 262_144) ||
    !response.body ||
    !response.headers.get('content-type')?.toLowerCase().includes('application/json')
  ) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const item = await reader.read();
      signal.throwIfAborted();
      if (item.done) break;
      size += item.value.byteLength;
      if (size > 262_144) {
        await reader.cancel();
        return null;
      }
      chunks.push(item.value);
    }
    const buffer = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      buffer.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const data: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(buffer));
    return isRecord(data) ? data : null;
  } catch {
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

function readRetryAfter(value: string | null, clock: () => number) {
  if (!value) return null;
  const seconds = /^\d+$/.test(value)
    ? Number(value)
    : Math.ceil((Date.parse(value) - clock()) / 1000);
  return Number.isFinite(seconds) ? Math.max(0, Math.min(seconds, 86_400)) : null;
}

function sanitizeMessage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = Array.from(raw)
    .filter((ch) => !hasControlCharacters(ch))
    .join('')
    .slice(0, 512);
  return clean || undefined;
}

function readRegistrationError(
  status: number,
  code: string | undefined,
  message: string | undefined,
): AuthError | null {
  if (code === 'email_exists') {
    return {
      kind: 'business',
      httpStatus: status,
      field: 'email',
      upstreamCode: 'registration_email_taken',
      ...(message ? { message } : {}),
    };
  }
  if (code === 'invalid_verification_code') {
    return {
      kind: 'business',
      httpStatus: status,
      field: 'verificationCode',
      upstreamCode: 'registration_code_invalid',
      ...(message ? { message } : {}),
    };
  }
  if (code === 'registration_not_authorized' || code === 'registration_mode_unsupported') {
    return {
      kind: 'business',
      httpStatus: status,
      upstreamCode: 'registration_changed',
      ...(message ? { message } : {}),
    };
  }
  if (code === 'turnstile_failed' || code === 'turnstile_required') {
    return {
      kind: 'business',
      httpStatus: status,
      field: 'turnstile',
      upstreamCode: code,
      ...(message ? { message } : {}),
    };
  }
  return null;
}

function authErrorKindFromStatus(status: number): AuthError['kind'] {
  if (status === 429) return 'rate-limited';
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  return status >= 500 ? 'network' : 'business';
}

function extractErrorDetails(
  status: number,
  body: Record<string, unknown> | null,
): { code: string | undefined; message: string | undefined } {
  const errObj = body && isRecord(body.error) ? body.error : body;
  return {
    code: typeof errObj?.code === 'string' ? errObj.code : undefined,
    message: status < 500 ? sanitizeMessage(errObj?.message) : undefined,
  };
}

function readConsoleAuthError(
  response: Response,
  body: Record<string, unknown> | null,
  { clock, endpoint }: { clock: () => number; endpoint: AuthEndpoint },
): AuthError {
  const { status, headers } = response;
  if (endpoint === 'self' && status === 401) {
    return { kind: 'unauthenticated', httpStatus: status, upstreamCode: 'AUTH_TOKEN_EXPIRED' };
  }
  const { code, message } = extractErrorDetails(status, body);
  if (endpoint === 'register' || endpoint === 'registration-email-code') {
    const regErr = readRegistrationError(status, code, message);
    if (regErr) return regErr;
  }
  const retry = status === 429 ? readRetryAfter(headers.get('retry-after'), clock) : null;
  return {
    kind: authErrorKindFromStatus(status),
    httpStatus: status,
    ...(code ? { upstreamCode: code } : {}),
    ...(message ? { message } : {}),
    ...(retry !== null ? { retryAfterSeconds: retry } : {}),
  };
}
