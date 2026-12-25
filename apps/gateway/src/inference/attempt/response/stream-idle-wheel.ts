import { ModelError } from "@gateway/ai/values";

export type IdleTimeoutEntry = {
  deadlineMs: number;
  readonly onTimeout: () => void;
};

export type SharedIdleTimeoutWheelOptions = {
  readonly tickMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
};

export type SharedIdleTimeoutWheel = {
  readonly size: number;
  readonly timerActive: boolean;
  register(deadlineMs: number, onTimeout: () => void): IdleTimeoutEntry;
  touch(entry: IdleTimeoutEntry, deadlineMs: number): void;
  unregister(entry: IdleTimeoutEntry): void;
  sweep(nowMs?: number): void;
  clear(): void;
};

export function createSharedIdleTimeoutWheel(
  options: SharedIdleTimeoutWheelOptions = {},
): SharedIdleTimeoutWheel {
  const tickMs = Math.max(10, Math.trunc(options.tickMs ?? 1_000));
  const nowMs = options.nowMs ?? (() => Date.now());
  const entries = new Set<IdleTimeoutEntry>();
  let timer: ReturnType<typeof setInterval> | null = null;

  const stopTimerIfEmpty = (): void => {
    if (entries.size === 0 && timer !== null) {
      clearInterval(timer);
      timer = null;
    }
  };

  const sweep = (nowOverride?: number): void => {
    const currentMs = nowOverride ?? nowMs();
    for (const entry of entries) {
      if (currentMs >= entry.deadlineMs) {
        entries.delete(entry);
        try {
          entry.onTimeout();
        } catch {}
      }
    }
    stopTimerIfEmpty();
  };

  return {
    get size() {
      return entries.size;
    },
    get timerActive() {
      return timer !== null;
    },
    register(deadlineMs: number, onTimeout: () => void): IdleTimeoutEntry {
      const entry: IdleTimeoutEntry = { deadlineMs, onTimeout };
      entries.add(entry);
      if (timer === null) {
        timer = setInterval(() => {
          sweep();
        }, tickMs);
        timer.unref();
      }
      return entry;
    },
    touch(entry: IdleTimeoutEntry, deadlineMs: number): void {
      entry.deadlineMs = deadlineMs;
    },
    unregister(entry: IdleTimeoutEntry): void {
      entries.delete(entry);
      stopTimerIfEmpty();
    },
    sweep,
    clear(): void {
      entries.clear();
      if (timer !== null) {
        clearInterval(timer);
        timer = null;
      }
    },
  };
}

export const sharedStreamIdleWheel: SharedIdleTimeoutWheel = createSharedIdleTimeoutWheel();

export type StreamReadResult = Awaited<ReturnType<ReadableStreamDefaultReader<Uint8Array>["read"]>>;

export type StreamReadGuard = {
  read(timeoutMs: number): Promise<StreamReadResult>;
  pause(): void;
  dispose(): void;
};

export function createStreamReadGuard(input: {
  readonly reader: ReadableStreamDefaultReader<Uint8Array>;
  readonly clientSignal?: AbortSignal | undefined;
  readonly drainSignal?: AbortSignal | undefined;
  readonly wheel?: SharedIdleTimeoutWheel | undefined;
  readonly abortUpstream?: ((reason: unknown) => void) | undefined;
}): StreamReadGuard {
  const { reader, clientSignal, drainSignal, abortUpstream } = input;
  const wheel = input.wheel ?? sharedStreamIdleWheel;
  let abortError: ModelError | null = null;
  let idleEntry: IdleTimeoutEntry | null = null;
  let disposed = false;

  const triggerAbort = (error: ModelError): void => {
    if (abortError !== null) return;
    abortError = error;
    if (idleEntry !== null) {
      wheel.unregister(idleEntry);
      idleEntry = null;
    }
    void reader.cancel(error).catch(() => undefined);
    abortUpstream?.(error);
  };

  const onClientAbort = (): void => {
    triggerAbort(new ModelError(499, "client_aborted", "Client disconnected"));
  };
  const onDrainAbort = (): void => {
    triggerAbort(new ModelError(503, "gateway_draining", "Gateway is shutting down"));
  };
  const onIdleTimeout = (): void => {
    idleEntry = null;
    triggerAbort(new ModelError(502, "stream_idle_timeout", "Upstream stream idle timeout"));
  };

  if (clientSignal) {
    if (clientSignal.aborted) onClientAbort();
    else clientSignal.addEventListener("abort", onClientAbort, { once: true });
  }
  if (drainSignal) {
    if (drainSignal.aborted) onDrainAbort();
    else drainSignal.addEventListener("abort", onDrainAbort, { once: true });
  }

  return {
    async read(timeoutMs: number): Promise<StreamReadResult> {
      if (abortError !== null) throw abortError;
      if (clientSignal?.aborted) {
        onClientAbort();
        throw abortError!;
      }
      if (drainSignal?.aborted) {
        onDrainAbort();
        throw abortError!;
      }
      const deadlineMs = Date.now() + timeoutMs;
      if (idleEntry === null) {
        idleEntry = wheel.register(deadlineMs, onIdleTimeout);
      } else {
        wheel.touch(idleEntry, deadlineMs);
      }
      try {
        const res = await reader.read();
        if (abortError !== null) throw abortError;
        return res;
      } catch (error) {
        if (abortError !== null) throw abortError;
        throw error;
      }
    },
    pause(): void {
      if (idleEntry !== null) {
        wheel.touch(idleEntry, Number.POSITIVE_INFINITY);
      }
    },
    dispose(): void {
      if (disposed) return;
      disposed = true;
      if (idleEntry !== null) {
        wheel.unregister(idleEntry);
        idleEntry = null;
      }
      if (clientSignal) clientSignal.removeEventListener("abort", onClientAbort);
      if (drainSignal) drainSignal.removeEventListener("abort", onDrainAbort);
    },
  };
}
