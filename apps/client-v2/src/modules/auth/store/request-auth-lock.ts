import type { AuthResult } from '../auth-contract';
import { createDeadline } from '../../../lib/async';

export async function requestAuthLock<T>(
  task: () => Promise<AuthResult<T>>,
  signal: AbortSignal,
): Promise<AuthResult<T>> {
  if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
  if (!globalThis.navigator?.locks) return { ok: false, error: { kind: 'unsupported' } };
  const queue = createDeadline(15000, { signal });
  try {
    return await navigator.locks.request('oneaster-auth', { signal: queue.signal }, async () => {
      queue.dispose();
      if (signal.aborted) return { ok: false, error: { kind: 'aborted' } };
      const result = await task();
      return signal.aborted ? { ok: false, error: { kind: 'aborted' } } : result;
    });
  } catch {
    return { ok: false, error: { kind: signal.aborted ? 'aborted' : 'network' } };
  } finally {
    queue.dispose();
  }
}
