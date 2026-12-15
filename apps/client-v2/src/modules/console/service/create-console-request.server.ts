import { createDeadline } from '../../../lib/async';
import 'server-only';
import { gatewayURL } from '../../../lib/gateway-url';
import type { AuthError, AuthResult } from '../../auth';
import { hasControlCharacters, isRecord } from '../../../lib/validation';
import type { ConsoleRequest, ConsoleRequestInput } from './console-contract';
import { DEFAULT_LOCALE } from '../../../i18n/locale-registry';

export interface ConsoleAccess {
  accessToken: string;
  upstreamUrl: string;
  timeoutMs: number;
  origin?: string;
  signal?: AbortSignal;
  locale?: string;
}

function allowed(input: ConsoleRequestInput): boolean {
  if (!input.path.startsWith('/api/v1/')) return false;
  if (input.path.includes('..') || input.path.includes('\\')) return false;
  const method = input.method ?? 'GET';
  return ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
}

export function createConsoleRequest(
  access: ConsoleAccess,
  fetcher: typeof globalThis.fetch = globalThis.fetch,
): ConsoleRequest {
  return async (input) => {
    if (access.signal?.aborted || input.signal?.aborted) {
      return { ok: false, error: { kind: 'aborted' } };
    }
    if (!allowed(input)) {
      return { ok: false, error: { kind: 'forbidden' } };
    }
    const url = gatewayURL(access.upstreamUrl, input.path);
    for (const [name, value] of Object.entries(input.query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(name, value);
    }
    const cancellation = requestCancellation(access, input);
    const { signal } = cancellation;
    try {
      const response = await fetcher(url, {
        method: input.method ?? 'GET',
        headers: requestHeaders(input, access),
        body: input.body ? JSON.stringify(input.body) : undefined,
        cache: 'no-store',
        redirect: 'manual',
        signal,
      });
      const result = await parseConsoleResponse(response, signal);
      return cancellationResult(result, cancellation);
    } catch {
      return { ok: false, error: { kind: cancellationFailure(cancellation) } };
    } finally {
      cancellation.dispose();
    }
  };
}

function requestHeaders(input: ConsoleRequestInput, access: ConsoleAccess): HeadersInit {
  return {
    Accept: 'application/json',
    'Accept-Language': access.locale ?? DEFAULT_LOCALE,
    'Content-Type': 'application/json',
    Authorization: `Bearer ${access.accessToken}`,
    ...(access.origin ? { Origin: access.origin } : {}),
    ...(input.idempotencyKey ? { 'Idempotency-Key': input.idempotencyKey } : {}),
  };
}

export async function readLimitedBody(
  response: Response,
  limit: number,
  signal?: AbortSignal,
): Promise<Uint8Array | null> {
  if (!response.body || Number(response.headers.get('content-length')) > limit || signal?.aborted) {
    await response.body?.cancel();
    return null;
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal?.addEventListener('abort', cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      if (signal?.aborted) return null;
      if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        return null;
      }
      chunks.push(chunk.value);
    }
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
}

async function readJson(response: Response, signal?: AbortSignal): Promise<unknown> {
  if (!response.headers.get('content-type')?.toLowerCase().includes('application/json')) {
    await response.body?.cancel();
    return null;
  }
  const bytes = await readLimitedBody(response, 4_194_304, signal);
  try {
    return bytes ? JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)) : null;
  } catch {
    return null;
  }
}

function sanitizeMessage(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const clean = Array.from(raw)
    .filter((ch) => !hasControlCharacters(ch))
    .join('')
    .slice(0, 512);
  return clean || undefined;
}

function extractErrorObject(body: unknown): Record<string, unknown> | null {
  if (!isRecord(body)) return null;
  return isRecord(body.error) ? body.error : body;
}

function mapStatusToErrorKind(status: number): AuthError['kind'] {
  if (status === 401) return 'unauthenticated';
  if (status === 403) return 'forbidden';
  if (status === 429) return 'rate-limited';
  return status >= 500 ? 'network' : 'business';
}

function readErrorPayload(response: Response, body: unknown): AuthError {
  const { status } = response;
  const errObj = extractErrorObject(body);
  const code = typeof errObj?.code === 'string' ? errObj.code : undefined;
  const message = status < 500 ? sanitizeMessage(errObj?.message) : undefined;
  const retryHeader = response.headers.get('retry-after');
  const retryNum = retryHeader ? Number(retryHeader) : NaN;
  return {
    kind: mapStatusToErrorKind(status),
    httpStatus: status,
    ...(code ? { upstreamCode: code } : {}),
    ...(message ? { message } : {}),
    ...(status === 429 && Number.isFinite(retryNum) && retryNum > 0
      ? { retryAfterSeconds: Math.ceil(retryNum) }
      : {}),
  };
}

export async function parseConsoleResponse(
  response: Response,
  signal?: AbortSignal,
): Promise<AuthResult<unknown>> {
  if (response.status >= 300 && response.status < 400) {
    await response.body?.cancel();
    return { ok: false, error: { kind: 'invalid-response' } };
  }
  if (response.status === 204) {
    return { ok: true, data: {} };
  }
  const body = await readJson(response, signal).catch(() => null);
  if (!response.ok) {
    return { ok: false, error: readErrorPayload(response, body) };
  }
  return { ok: true, data: body ?? {} };
}

function requestCancellation(access: ConsoleAccess, input: ConsoleRequestInput) {
  const callerSignals = [access.signal, input.signal].filter(
    (item): item is AbortSignal => item !== undefined,
  );
  const caller = callerSignals.length > 0 ? AbortSignal.any(callerSignals) : undefined;
  const lifetime = createDeadline(access.timeoutMs, { signal: caller });
  return {
    signal: lifetime.signal,
    callerAborted: () => Boolean(caller?.aborted),
    timedOut: () => lifetime.signal.aborted && !caller?.aborted,
    dispose: lifetime.dispose,
  };
}

function cancellationFailure(
  cancellation: ReturnType<typeof requestCancellation>,
): 'aborted' | 'timeout' | 'network' {
  if (cancellation.callerAborted()) return 'aborted';
  return cancellation.timedOut() ? 'timeout' : 'network';
}

function cancellationResult(
  result: AuthResult<unknown>,
  cancellation: ReturnType<typeof requestCancellation>,
): AuthResult<unknown> {
  if (cancellation.callerAborted()) return { ok: false, error: { kind: 'aborted' } };
  if (cancellation.timedOut()) return { ok: false, error: { kind: 'timeout' } };
  return result;
}
