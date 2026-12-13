import { GatewayError } from "@gateway/contracts";

const STREAM_QUEUING_STRATEGY = new ByteLengthQueuingStrategy({ highWaterMark: 64 * 1024 });

export type StreamWriter = {
  enqueue(
    chunk: Uint8Array,
    knownHasText?: boolean,
    businessOutput?: boolean | (() => void),
  ): void | Promise<void>;
  close(): void;
};

export function createStreamRelay(
  execute: (writer: StreamWriter) => Promise<void>,
  options: {
    signal: AbortSignal;
    cancel: () => void;
    fail: () => Promise<unknown>;
    abortedFrame: (canEnqueue: boolean) => Uint8Array | undefined;
    finish: () => void;
    onEnqueued?: (chunk: Uint8Array) => boolean;
    onFirstTextEnqueued?: () => void;
    onBusinessOutput?: (chunk: Uint8Array, progress?: () => void) => void;
  },
): ReadableStream<Uint8Array> {
  let resume: (() => void) | undefined;
  let cancelled = false;
  let onEnqueued = options.onEnqueued;
  let onFirstTextEnqueued = options.onFirstTextEnqueued;
  let running: Promise<void>;
  const notifyEnqueued = (chunk: Uint8Array, knownHasText?: boolean) => {
    if (knownHasText === true) {
      if (onFirstTextEnqueued) {
        const fn = onFirstTextEnqueued;
        onFirstTextEnqueued = undefined;
        onEnqueued = undefined;
        fn();
      } else if (onEnqueued) {
        try {
          if (onEnqueued(chunk)) onEnqueued = undefined;
        } catch {
          onEnqueued = undefined;
        }
      }
      return;
    }
    if (knownHasText === false) return;
    if (onEnqueued) {
      try {
        if (onEnqueued(chunk)) {
          onEnqueued = undefined;
          onFirstTextEnqueued = undefined;
        }
      } catch {
        onEnqueued = undefined;
        onFirstTextEnqueued = undefined;
      }
    }
  };
  const wake = () => {
    const unblock = resume;
    resume = undefined;
    unblock?.();
  };
  return new ReadableStream<Uint8Array>(
    {
      start(controller) {
        options.signal.addEventListener("abort", wake, { once: true });
        let closed = false;
        const close = () => {
          if (cancelled || closed) return;
          closed = true;
          if (options.signal.aborted) {
            const canEnqueue = (controller.desiredSize ?? 0) > 0;
            const failure = options.abortedFrame(canEnqueue);
            if (failure && !canEnqueue) {
              controller.error(options.signal.reason);
              return;
            }
            if (failure) controller.enqueue(failure);
          }
          controller.close();
        };
        running = execute({
          enqueue(chunk, knownHasText, businessOutput) {
            const send = () => {
              if (cancelled || options.signal.aborted) {
                throw options.signal.reason ?? new Error("Client cancelled the stream");
              }
              controller.enqueue(chunk);
              if (businessOutput)
                options.onBusinessOutput?.(
                  chunk,
                  businessOutput === true ? undefined : businessOutput,
                );
              notifyEnqueued(chunk, knownHasText);
            };
            if (!cancelled && !options.signal.aborted && (controller.desiredSize ?? 0) <= 0) {
              return new Promise<void>((resolve) => {
                resume = resolve;
              }).then(send);
            }
            send();
          },
          close,
        })
          .then(close)
          .catch(async (error: unknown) => {
            if (!cancelled && !closed) {
              if (options.signal.aborted) close();
              else controller.error(error);
            }
            await options.fail();
          })
          .finally(() => {
            options.signal.removeEventListener("abort", wake);
            options.finish();
          });
      },
      pull: wake,
      cancel() {
        cancelled = true;
        options.cancel();
        wake();
        return running;
      },
    },
    STREAM_QUEUING_STRATEGY,
  );
}

type IdleWatch = {
  deadlineMs: number;
  onTimeout: () => void;
};

const activeIdleWatches = new Set<IdleWatch>();
let idleWatchTimer: ReturnType<typeof setInterval> | undefined;

function stopIdleWatchTimerIfEmpty(): void {
  if (activeIdleWatches.size > 0 || !idleWatchTimer) return;
  clearInterval(idleWatchTimer);
  idleWatchTimer = undefined;
}

function ensureIdleWatchTimer(): void {
  if (idleWatchTimer) return;
  idleWatchTimer = setInterval(() => {
    if (activeIdleWatches.size === 0) {
      stopIdleWatchTimerIfEmpty();
      return;
    }
    const now = performance.now();
    for (const watch of activeIdleWatches) {
      if (now >= watch.deadlineMs) {
        activeIdleWatches.delete(watch);
        watch.onTimeout();
      }
    }
    stopIdleWatchTimerIfEmpty();
  }, 250);
  idleWatchTimer.unref();
}

export function createStreamChunkReader(
  reader: ReadableStreamDefaultReader<Uint8Array>,
  timeoutMs: number,
  onTimeout: () => void,
  signal: AbortSignal,
) {
  const abort = () => void reader.cancel(signal.reason).catch(() => undefined);
  signal.addEventListener("abort", abort, { once: true });
  const useSweep = timeoutMs >= 1500;
  const watch: IdleWatch | null = useSweep ? { deadlineMs: Infinity, onTimeout } : null;

  return {
    async read() {
      signal.throwIfAborted();
      if (watch) {
        watch.deadlineMs = performance.now() + timeoutMs;
        activeIdleWatches.add(watch);
        ensureIdleWatchTimer();
        try {
          const next = await reader.read();
          signal.throwIfAborted();
          return next;
        } finally {
          activeIdleWatches.delete(watch);
          stopIdleWatchTimerIfEmpty();
        }
      }
      const timer = setTimeout(onTimeout, timeoutMs);
      timer.unref();
      try {
        const next = await reader.read();
        signal.throwIfAborted();
        return next;
      } finally {
        clearTimeout(timer);
      }
    },
    dispose() {
      if (watch) {
        activeIdleWatches.delete(watch);
        stopIdleWatchTimerIfEmpty();
      }
      signal.removeEventListener("abort", abort);
    },
  };
}

export async function peekStream<T>(
  source: ReadableStream<Uint8Array>,
  inspect: (chunk: Uint8Array, final: boolean) => T | undefined | Promise<T | undefined>,
  signal: AbortSignal,
): Promise<{ body: ReadableStream<Uint8Array>; found: T | undefined }> {
  signal.throwIfAborted();
  const reader = source.getReader();
  const abort = () => void reader.cancel(signal.reason).catch(() => undefined);
  signal.addEventListener("abort", abort, { once: true });
  const buffered: Uint8Array[] = [];
  let remaining = 1024 * 1024;
  let found: T | undefined;
  let done = false;
  try {
    while (found === undefined) {
      const step = await reader.read();
      signal.throwIfAborted();
      if (step.done) {
        found = await inspect(new Uint8Array(0), true);
        signal.throwIfAborted();
        done = true;
        break;
      }
      const chunk = step.value;
      const inspected = chunk.byteLength <= remaining ? chunk : chunk.subarray(0, remaining);
      if (inspected.byteLength > 0) {
        const result = inspect(inspected, false);
        found = result instanceof Promise ? await result : result;
        signal.throwIfAborted();
      }
      if (found === undefined && inspected.byteLength < chunk.byteLength) {
        throw new GatewayError(
          502,
          "upstream_stream_error",
          "Upstream stream prelude exceeds limit",
        );
      }
      buffered.push(chunk);
      remaining -= inspected.byteLength;
    }
  } catch (error) {
    await reader.cancel(error).catch(() => undefined);
    reader.releaseLock();
    throw error;
  } finally {
    signal.removeEventListener("abort", abort);
  }

  let offset = 0;
  let released = false;
  let cancelled = false;
  const release = () => {
    if (released) return;
    released = true;
    reader.releaseLock();
  };
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        const initial = buffered[offset];
        if (initial) {
          offset++;
          controller.enqueue(initial);
          if (offset === buffered.length) {
            buffered.length = 0;
            offset = 0;
          }
          return;
        }
        try {
          if (!done) {
            const next = await reader.read();
            if (!next.done) {
              controller.enqueue(next.value);
              return;
            }
          }
          release();
          if (!cancelled) controller.close();
        } catch (error) {
          release();
          if (!cancelled) controller.error(error);
        }
      },
      async cancel(reason) {
        cancelled = true;
        await reader.cancel(reason).catch(() => undefined);
        release();
      },
    },
    { highWaterMark: 0 },
  );
  return { body, found };
}
