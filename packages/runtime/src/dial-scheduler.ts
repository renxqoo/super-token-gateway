import { UpstreamPreDispatchError } from "@gateway/contracts";

export type DialLimits = {
  concurrency?: number;
  startsPerSecond?: number;
  maxQueueWaitMs?: number;
  maxQueueBytes?: number;
};

export type HttpPoolOptions = {
  dial?: DialLimits | undefined;
  maxQueued?: number | undefined;
  maxQueueBytes?: number | undefined;
  maxIdle?: number | undefined;
  dialConcurrency?: number | undefined;
  dialRatePerSec?: number | undefined;
  dialMaxQueued?: number | undefined;
};

export const DEFAULT_DIAL_QUEUE_WAIT_MS = 10_000;

export function resolveHttpPoolConfig(maxConnections: number, options?: HttpPoolOptions) {
  if (!Number.isSafeInteger(maxConnections) || maxConnections < 1 || maxConnections > 65535) {
    throw new RangeError("Invalid upstream connection capacity");
  }
  const highConcurrency = maxConnections > 1024;
  const maxIdle =
    options?.maxIdle ??
    (highConcurrency
      ? Math.min(maxConnections, Math.max(512, Math.floor(maxConnections / 2)))
      : Math.min(4096, Math.max(1, Math.floor(maxConnections / 2))));
  const maxQueued =
    options?.maxQueued ?? (highConcurrency ? Math.max(1024, maxConnections) : maxConnections);
  const maxQueueBytes =
    options?.maxQueueBytes ??
    options?.dial?.maxQueueBytes ??
    (highConcurrency
      ? Math.max(64 * 1024 * 1024, Math.min(512 * 1024 * 1024, maxConnections * 16 * 1024))
      : 64 * 1024 * 1024);
  const dialMaxQueued =
    options?.dialMaxQueued ??
    options?.maxQueued ??
    (highConcurrency ? Math.max(1024, maxConnections) : maxConnections);
  if (
    !Number.isSafeInteger(maxIdle) ||
    maxIdle < 0 ||
    maxIdle > 65535 ||
    !Number.isSafeInteger(maxQueued) ||
    maxQueued < 1 ||
    !Number.isSafeInteger(maxQueueBytes) ||
    maxQueueBytes < 1
  ) {
    throw new RangeError("Invalid upstream connection capacity");
  }
  const dialLimits: DialLimits = {
    ...options?.dial,
    concurrency:
      options?.dialConcurrency ?? options?.dial?.concurrency ?? (highConcurrency ? 256 : 16),
    startsPerSecond:
      options?.dialRatePerSec ??
      options?.dial?.startsPerSecond ??
      (highConcurrency ? 20_000 : 2000),
    maxQueueBytes,
  };
  return {
    maxIdle,
    maxQueued,
    maxQueueBytes,
    maxQueueWaitMs: options?.dial?.maxQueueWaitMs ?? DEFAULT_DIAL_QUEUE_WAIT_MS,
    dialMaxQueued,
    dialLimits,
  };
}

export function dialTargetKey(host: string, port: number): string {
  return `${host}\0${port}`;
}

export type DialPermit = {
  start(): (() => void) | undefined;
  release(): void;
};

type Waiter = { grant: () => void; reject: (error: UpstreamPreDispatchError) => void };
type Destination = {
  tokens: number;
  updatedAt: number;
  reserved: number;
  active: number;
  waiting: Set<Waiter>;
  timer?: ReturnType<typeof setTimeout> | undefined;
};

const capacity = () =>
  new UpstreamPreDispatchError("upstream_capacity", "Upstream dial queue capacity exceeded");
const cancelled = () =>
  new UpstreamPreDispatchError(
    "upstream_not_dispatched",
    "Upstream dial cancelled before dispatch",
  );

export function createDialScheduler(maxQueued: number, limits: DialLimits = {}) {
  const {
    concurrency = 16,
    startsPerSecond = 2000,
    maxQueueWaitMs = DEFAULT_DIAL_QUEUE_WAIT_MS,
    maxQueueBytes = 64 * 1024 * 1024,
  } = limits;
  if (
    ![maxQueued, concurrency, startsPerSecond, maxQueueWaitMs, maxQueueBytes].every(
      (value) => Number.isSafeInteger(value) && value > 0,
    )
  ) {
    throw new RangeError("Invalid upstream dial limits");
  }
  const rate = startsPerSecond / 1000;
  const destinations = new Map<string, Destination>();
  let queued = 0;
  let queuedBytes = 0;
  let closed = false;

  function refill(state: Destination) {
    const now = performance.now();
    state.tokens = Math.min(concurrency, state.tokens + (now - state.updatedAt) * rate);
    state.updatedAt = now;
  }

  function canGrant(state: Destination) {
    return state.active < concurrency && state.tokens - state.reserved >= 1;
  }

  function pump(target: string, state: Destination) {
    clearTimeout(state.timer);
    state.timer = undefined;
    if (closed) return;
    refill(state);
    while (canGrant(state) && state.waiting.size) {
      state.waiting.values().next().value!.grant();
    }
    let delay: number;
    if (state.waiting.size) {
      if (state.active === concurrency) return;
      delay = (state.reserved + 1 - state.tokens) / rate;
    } else {
      if (state.active) return;
      if (state.tokens >= concurrency) {
        destinations.delete(target);
        return;
      }
      delay = (concurrency - state.tokens) / rate;
    }
    state.timer = setTimeout(() => pump(target, state), Math.max(1, Math.ceil(delay)));
    state.timer.unref();
  }

  function reserve(target: string, state: Destination): DialPermit {
    state.reserved++;
    state.active++;
    let reserved = true;
    const releaseActive = () => {
      state.active--;
      pump(target, state);
    };
    return {
      start() {
        if (!reserved || closed) return undefined;
        reserved = false;
        refill(state);
        state.reserved--;
        state.tokens--;
        let completed = false;
        return () => {
          if (completed) return;
          completed = true;
          releaseActive();
        };
      },
      release() {
        if (!reserved) return;
        reserved = false;
        state.reserved--;
        releaseActive();
      },
    };
  }

  function acquireInternal(
    target: string,
    bytes: number,
    signal?: AbortSignal | null,
    deadline?: number,
  ): { permit: DialPermit } | { promise: Promise<DialPermit>; cancel: () => void } {
    const now = performance.now();
    if (closed || signal?.aborted || (deadline !== undefined && deadline <= now)) {
      throw cancelled();
    }
    let state = destinations.get(target);
    if (!state) {
      state = { tokens: concurrency, updatedAt: now, reserved: 0, active: 0, waiting: new Set() };
      destinations.set(target, state);
    }
    refill(state);
    if (!state.waiting.size && canGrant(state)) return { permit: reserve(target, state) };
    if (queued >= maxQueued || bytes > maxQueueBytes - queuedBytes) throw capacity();
    const destination = state;
    let cancelWaiter: () => void = () => undefined;
    const promise = new Promise<DialPermit>((resolve, reject) => {
      const budget = now + maxQueueWaitMs;
      const due = Math.min(budget, deadline ?? Infinity);
      const timedOut = () =>
        deadline !== undefined && deadline <= budget ? cancelled() : capacity();
      const cleanup = () => {
        if (!destination.waiting.delete(waiter)) return false;
        queued--;
        queuedBytes -= bytes;
        clearTimeout(timer);
        signal?.removeEventListener("abort", abort);
        return true;
      };
      const waiter: Waiter = {
        grant() {
          if (!cleanup()) return;
          if (performance.now() >= due) reject(timedOut());
          else resolve(reserve(target, destination));
        },
        reject(error) {
          if (!cleanup()) return;
          reject(error);
          pump(target, destination);
        },
      };
      cancelWaiter = () => {
        if (!cleanup()) return;
        pump(target, destination);
      };
      const abort = () => waiter.reject(cancelled());
      const timer = setTimeout(() => waiter.reject(timedOut()), Math.max(0, due - now));
      timer.unref();
      queued++;
      queuedBytes += bytes;
      destination.waiting.add(waiter);
      signal?.addEventListener("abort", abort, { once: true });
      pump(target, destination);
    });
    return { promise, cancel: cancelWaiter };
  }

  return {
    acquire(
      target: string,
      bytes: number,
      signal?: AbortSignal | null,
      deadline?: number,
    ): DialPermit | Promise<DialPermit> {
      const res = acquireInternal(target, bytes, signal, deadline);
      return "permit" in res ? res.permit : res.promise;
    },
    acquireCancellable: acquireInternal,
    close() {
      if (closed) return;
      closed = true;
      for (const state of destinations.values()) {
        clearTimeout(state.timer);
        for (const waiter of state.waiting) waiter.reject(cancelled());
      }
      destinations.clear();
    },
  };
}
