import { createDeadline, runAbortable } from '../../lib/async';
import { fetchPageApi } from '../../lib/page-language';
import type { AuthActionsPort, AuthResult } from './auth-contract';
import {
  authErrorHttpStatus,
  authServerTimeHeader,
  restoreAuthEnvelope,
} from './auth-http-contract';

export const restoreAuthSession: AuthActionsPort['restore'] = async (observeClock) => {
  const deadline = createDeadline(30_000);
  try {
    const response = await runAbortable(deadline.signal, () =>
      fetchPageApi('/api/auth/restore', {
        method: 'POST',
        credentials: 'same-origin',
        mode: 'same-origin',
        redirect: 'error',
        cache: 'no-store',
        signal: deadline.signal,
      }),
    );
    const receivedAt = performance.now();
    const serverTime = readServerTime(response.headers.get(authServerTimeHeader));
    const result = await readResponse(response, deadline.signal);
    if (!result) return unavailable(response.status >= 500 ? 'network' : 'invalid-response');
    const parsed = restoreAuthEnvelope.safeParse(result);
    if (!parsed.success) return unavailable('invalid-response');
    const envelope = parsed.data;
    if (envelope.ok) {
      if (response.status !== 200 || serverTime === null) return unavailable('invalid-response');
    } else if (response.status !== authErrorHttpStatus(envelope.error)) {
      return unavailable('invalid-response');
    }
    if (serverTime !== null) observeClock?.({ serverTime, receivedAt });
    return envelope;
  } catch {
    return unavailable(deadline.signal.aborted ? 'timeout' : 'network');
  } finally {
    deadline.dispose();
  }
};

function readServerTime(value: string | null) {
  if (!value || !/^\d{1,15}$/.test(value)) return null;
  const milliseconds = Number(value);
  return milliseconds > 0 ? milliseconds : null;
}

async function readResponse(response: Response, signal: AbortSignal): Promise<unknown> {
  if (
    !response.headers
      .get('content-type')
      ?.split(';')[0]
      .trim()
      .match(/^application\/json$/i)
  ) {
    const { body } = response;
    if (body) await runAbortable(signal, () => body.cancel());
    return undefined;
  }
  try {
    return await runAbortable(signal, () => response.json());
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof SyntaxError) return undefined;
    throw error;
  }
}

function unavailable(kind: 'timeout' | 'network' | 'invalid-response'): AuthResult<never> {
  return { ok: false, error: { kind } };
}
