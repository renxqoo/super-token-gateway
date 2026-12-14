import { QueryReadError } from './query-error';
import { createDeadline, delay, runAbortable } from '../async';

export interface QueryReadOptions {
  signal?: AbortSignal;
  budgetMs?: number;
  retry?: boolean;
}

export async function runQueryRead<T>(
  read: (signal: AbortSignal, remainingMs: number) => Promise<T>,
  { signal, budgetMs = 15000, retry = true }: QueryReadOptions = {},
): Promise<T> {
  const deadline = performance.now() + budgetMs;
  const lifetime = createDeadline(budgetMs, {
    signal,
    reason: new QueryReadError({ kind: 'timeout' }),
  });
  try {
    return await attemptRead(read, { signal: lifetime.signal, deadline, retry });
  } catch (error) {
    if (signal?.aborted) throw new QueryReadError({ kind: 'aborted' });
    throw error;
  } finally {
    lifetime.dispose();
  }
}

async function attemptRead<T>(
  read: (signal: AbortSignal, remainingMs: number) => Promise<T>,
  options: { signal: AbortSignal; deadline: number; retry: boolean },
) {
  for (let attempt = 0; ; attempt++) {
    const { signal, deadline } = options;
    signal.throwIfAborted();
    const remaining = deadline - performance.now();
    if (remaining <= 0) throw new QueryReadError({ kind: 'timeout' });
    try {
      const result = await runAbortable(signal, () => read(signal, remaining));
      if (performance.now() >= deadline) throw new QueryReadError({ kind: 'timeout' });
      return result;
    } catch (error) {
      signal.throwIfAborted();
      const failure =
        error instanceof QueryReadError ? error : new QueryReadError({ kind: 'network' });
      const wait = retryDelay(failure);
      if (!options.retry || attempt > 0 || wait === null || performance.now() + wait >= deadline)
        throw failure;
      await delay(wait, signal);
    }
  }
}

function retryDelay(error: QueryReadError) {
  if (error.kind === 'rate-limited') {
    const seconds = error.retryAfterSeconds;
    return seconds !== undefined && Number.isFinite(seconds) && seconds >= 0
      ? seconds * 1000
      : null;
  }
  if (error.kind === 'network' || error.kind === 'timeout') return 250;
  return null;
}
