import { scheduleDeadline } from './schedule-deadline';

export function createDeadline(
  timeoutMs: number,
  {
    signal: cancellation,
    reason = new DOMException('Timed out', 'TimeoutError'),
  }: { signal?: AbortSignal; reason?: unknown } = {},
) {
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort(cancellation?.reason);
  cancellation?.addEventListener('abort', cancel, { once: true });
  if (cancellation?.aborted) cancel();
  const stop = signal.aborted
    ? () => {}
    : scheduleDeadline(
        performance.now() + Math.max(0, timeoutMs),
        () => controller.abort(reason),
        () => performance.now(),
      );
  signal.addEventListener('abort', stop, { once: true });
  function dispose() {
    stop();
    signal.removeEventListener('abort', stop);
    cancellation?.removeEventListener('abort', cancel);
  }
  return {
    signal,
    dispose,
    cancel(this: void) {
      dispose();
      controller.abort();
    },
  };
}

export async function runAbortable<T>(signal: AbortSignal, operation: () => Promise<T>) {
  signal.throwIfAborted();
  let cancel: (() => void) | undefined;
  const aborted = new Promise<never>((_resolve, reject) => {
    cancel = () => reject(signal.reason);
    signal.addEventListener('abort', cancel, { once: true });
  });
  try {
    const result = await Promise.race([operation(), aborted]);
    signal.throwIfAborted();
    return result;
  } finally {
    if (cancel) signal.removeEventListener('abort', cancel);
  }
}

export async function delay(milliseconds: number, signal: AbortSignal) {
  signal.throwIfAborted();
  await new Promise<void>((resolve, reject) => {
    const cancel = () => {
      clearTimeout(timer);
      signal.removeEventListener('abort', cancel);
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', cancel);
      resolve();
    }, milliseconds);
    signal.addEventListener('abort', cancel, { once: true });
    if (signal.aborted) cancel();
  });
}
