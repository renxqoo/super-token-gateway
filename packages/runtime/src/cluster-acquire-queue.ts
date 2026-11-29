import type { RedisClient } from "bun";
import { failAcquire, type PendingAcquire } from "./cluster-redis.ts";

export function createAcquireQueue() {
  let pending: PendingAcquire[] = [];
  let deferred: PendingAcquire[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let nextDeadline = Infinity;

  function clearTimer() {
    clearTimeout(timer);
    timer = undefined;
    nextDeadline = Infinity;
  }

  function schedule(at: number) {
    if (at >= nextDeadline) return;
    clearTimeout(timer);
    nextDeadline = at;
    timer = setTimeout(
      () => expire(performance.now()),
      Math.max(1, Math.ceil(at - performance.now())),
    );
    timer.unref();
  }

  function expire(now: number) {
    clearTimer();
    let earliest = Infinity;
    const retain = (item: PendingAcquire) => {
      if (item.ingressDeadline === undefined) return true;
      if (item.ingressDeadline <= now) {
        item.resolve(failAcquire(item.ingressIp));
        return false;
      }
      earliest = Math.min(earliest, item.ingressDeadline);
      return true;
    };
    pending = pending.filter(retain);
    deferred = deferred.filter(retain);
    schedule(earliest);
  }

  return {
    get length() {
      return pending.length + deferred.length;
    },
    push(item: PendingAcquire) {
      pending.push(item);
      if (item.ingressDeadline !== undefined) schedule(item.ingressDeadline);
    },
    defer(batch: PendingAcquire[]) {
      deferred = batch;
      for (const item of batch)
        if (item.ingressDeadline !== undefined) schedule(item.ingressDeadline);
    },
    take(max: number): { batch: PendingAcquire[]; deferred: boolean } | undefined {
      if (timer !== undefined) {
        const now = performance.now();
        if (now >= nextDeadline) expire(now);
      }
      if (deferred.length) {
        const batch = deferred;
        deferred = [];
        if (!pending.length) clearTimer();
        return { batch, deferred: true };
      }
      if (!pending.length) return undefined;
      if (pending.length > max) return { batch: pending.splice(0, max), deferred: false };
      const batch = pending;
      pending = [];
      clearTimer();
      return { batch, deferred: false };
    },
    failFor(client?: RedisClient) {
      const retain = (item: PendingAcquire) => {
        if (client && item.redis !== client) return true;
        item.resolve(failAcquire(item.ingressIp));
        return false;
      };
      pending = pending.filter(retain);
      deferred = deferred.filter(retain);
      if (!pending.length && !deferred.length) clearTimer();
    },
  };
}
