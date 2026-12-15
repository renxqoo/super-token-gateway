import 'server-only';
import { isRecord } from '../../../lib/validation';
import { createDeadline } from '../../../lib/async';
import { registrationOutcome, type AuthResult } from '../auth-contract';
import { authErrorHttpStatus, projectAuthHttpError } from '../auth-http-contract';
import { createAuthService } from './create-auth-service.server';
import { readAuthConfig } from './read-auth-config.server';

export async function sendRegistrationCodeResponse(request: Request) {
  if (request.signal.aborted) return respond({ ok: false, error: { kind: 'aborted' } });
  const configuration = readAuthConfig();
  if (!configuration.ok) return respond({ ok: false, error: configuration.error });
  if (request.headers.get('origin') !== configuration.data.appOrigin)
    return respond({ ok: false, error: { kind: 'forbidden' } });
  if (new URL(request.url).search) return respond({ ok: false, error: { kind: 'validation' } });

  const budget = createDeadline(configuration.data.timeoutMs, { signal: request.signal });
  try {
    const input = await readEmailRequest(request, budget.signal);
    if (!input) return respond({ ok: false, error: { kind: 'validation' } });
    const service = createAuthService(configuration, { requestHeaders: request.headers });
    const result = await service.sendRegistrationCode(input.email, budget.signal);
    if (budget.signal.aborted) return budgetFailure(request.signal, result);
    return respond(result);
  } catch {
    return budget.signal.aborted
      ? budgetFailure(request.signal)
      : respond({ ok: false, error: { kind: 'network' } });
  } finally {
    budget.dispose();
  }
}

function budgetFailure(signal: AbortSignal, result?: AuthResult<null>) {
  if (signal.aborted) return respond({ ok: false, error: { kind: 'aborted' } });
  const unknown =
    result && !result.ok && result.error.upstreamCode === registrationOutcome.sendUnknown;
  return respond({
    ok: false,
    error: {
      kind: 'timeout',
      upstreamCode: unknown ? registrationOutcome.sendUnknown : registrationOutcome.sendNotStarted,
    },
  });
}

const maxBytes = 1024;

function isEmailRequest(headers: Headers) {
  const length = headers.get('content-length');
  return (
    /^application\/json(?:\s*;|$)/i.test(headers.get('content-type') ?? '') &&
    (length === null || (/^\d+$/.test(length) && Number(length) <= maxBytes))
  );
}

async function readEmailRequest(request: Request, signal: AbortSignal) {
  if (!isEmailRequest(request.headers)) {
    void request.body?.cancel().catch(() => {});
    return null;
  }
  const reader = request.body?.getReader();
  if (!reader) return null;
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let text = '';
  let size = 0;
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) return null;
      text += decoder.decode(value, { stream: true });
    }
    const input: unknown = JSON.parse(text + decoder.decode());
    return isRecord(input) && Object.keys(input).length === 1 && typeof input.email === 'string'
      ? { email: input.email }
      : null;
  } catch {
    signal.throwIfAborted();
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

function respond(result: AuthResult<null>) {
  const error = result.ok ? null : projectAuthHttpError(result.error);
  return Response.json(error ? { ok: false, error } : result, {
    status: error ? authErrorHttpStatus(error) : 200,
    headers: { 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
  });
}
