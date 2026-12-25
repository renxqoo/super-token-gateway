import type { RenewHoldItem } from "@gateway/billing";
import type { GatewayDeps } from "./types.ts";

type ActiveHoldEntry = {
  readonly orgId: string;
  readonly requestId: string;
  readonly ttlMs: number;
  readonly intervalMs: number;
  nextRenewAtMs: number;
};

type SharedHoldRenewer = {
  readonly entries: Map<string, ActiveHoldEntry>;
  timer: ReturnType<typeof setInterval> | null;
  tickMs: number;
};

const holdRenewers = new WeakMap<GatewayDeps["quotaGuard"], SharedHoldRenewer>();

export function registerSharedHoldRenewal(
  quotaGuard: GatewayDeps["quotaGuard"],
  orgId: string,
  requestId: string,
  ttlMs: number,
  intervalMs: number,
): () => void {
  let renewer = holdRenewers.get(quotaGuard);
  if (!renewer) {
    renewer = { entries: new Map(), timer: null, tickMs: 0 };
    holdRenewers.set(quotaGuard, renewer);
  }
  const safeInterval = Math.max(10, Math.trunc(intervalMs));
  const desiredTick = Math.min(1000, Math.max(10, Math.floor(safeInterval / 2)));
  const now = Date.now();
  const initialDelayMs = Math.max(10, Math.round(safeInterval * (0.9 + Math.random() * 0.2)));
  renewer.entries.set(requestId, {
    orgId,
    requestId,
    ttlMs,
    intervalMs: safeInterval,
    nextRenewAtMs: now + initialDelayMs,
  });
  if (!renewer.timer || desiredTick < renewer.tickMs) {
    if (renewer.timer) clearInterval(renewer.timer);
    renewer.tickMs = desiredTick;
    const currentRenewer = renewer;
    const timer = setInterval(() => {
      if (currentRenewer.entries.size === 0) {
        clearInterval(timer);
        if (currentRenewer.timer === timer) {
          currentRenewer.timer = null;
          currentRenewer.tickMs = 0;
        }
        return;
      }
      const tickNow = Date.now();
      const due: RenewHoldItem[] = [];
      for (const entry of currentRenewer.entries.values()) {
        if (tickNow >= entry.nextRenewAtMs) {
          entry.nextRenewAtMs = tickNow + entry.intervalMs;
          due.push({
            orgId: entry.orgId,
            requestId: entry.requestId,
            ttlMs: entry.ttlMs,
          });
        }
      }
      if (due.length > 0) {
        void quotaGuard.renewHoldBatch(due).catch(() => undefined);
      }
    }, desiredTick);
    timer.unref();
    renewer.timer = timer;
  }
  let stopped = false;
  return () => {
    if (stopped) return;
    stopped = true;
    renewer.entries.delete(requestId);
    if (renewer.entries.size === 0 && renewer.timer) {
      clearInterval(renewer.timer);
      renewer.timer = null;
      renewer.tickMs = 0;
    }
  };
}
