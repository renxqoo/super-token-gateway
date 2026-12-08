import { batchRenewSha, type ActivePermit } from "./cluster-redis.ts";

export function safetyMarginFor(leaseTtlMs: number): number {
  return Math.min(1000, Math.max(15, Math.floor(leaseTtlMs / 6)));
}

export function jitteredRenewDelay(renewEveryMs: number): number {
  if (renewEveryMs < 200) return renewEveryMs;
  const factor = 0.85 + Math.random() * 0.3;
  return Math.max(50, Math.floor(renewEveryMs * factor));
}

export function buildPermitRenewalArgs(
  permits: readonly { concKey: string; member: string; leaseTtlStr: string }[],
): string[] {
  const args = [batchRenewSha, String(permits.length)];
  for (const permit of permits) args.push(permit.concKey);
  for (const permit of permits) args.push(permit.member, permit.leaseTtlStr);
  return args;
}

export function createActivePermit(
  concKey: string,
  member: string,
  leaseTtlMs: number,
  leaseTtlStr: string,
  onRevoke: (() => void) | undefined,
  batchNowMs: number,
): { entry: ActivePermit; isShort: boolean } {
  const revoked = onRevoke ? null : new AbortController();
  const renewEveryMs = Math.max(1, Math.floor(leaseTtlMs / 3));
  const safetyMarginMs = safetyMarginFor(leaseTtlMs);
  const isShort = leaseTtlMs < 3000;
  return {
    isShort,
    entry: {
      concKey,
      member,
      leaseTtlMs,
      leaseTtlStr,
      renewEveryMs,
      safetyMarginMs,
      confirmedExpiresAtMs: batchNowMs + leaseTtlMs,
      nextRenewAtMs: batchNowMs + (isShort ? renewEveryMs : jitteredRenewDelay(renewEveryMs)),
      renewing: false,
      released: false,
      onRevoke,
      revoked,
    },
  };
}

export async function reconcilePermitsOnReconnect(input: {
  sweepPermits: ReadonlySet<ActivePermit>;
  shortPermits: ReadonlySet<ActivePermit>;
  renewBatchMax: number;
  flushRecovery: () => Promise<void>;
  hasPendingRecovery: () => boolean;
  renewBatch: (group: ActivePermit[], isShort: boolean) => Promise<void>;
  scheduleShortRenew: (permit: ActivePermit) => void;
}): Promise<void> {
  await input.flushRecovery();
  const activeSweep: ActivePermit[] = [];
  for (const p of input.sweepPermits) {
    if (!p.released) {
      p.renewing = true;
      activeSweep.push(p);
    }
  }
  const activeShort: ActivePermit[] = [];
  for (const p of input.shortPermits) {
    if (!p.released) {
      if (p.shortTimer) {
        clearTimeout(p.shortTimer);
        p.shortTimer = undefined;
      }
      p.renewing = true;
      activeShort.push(p);
    }
  }
  const verifyGroup = async (group: ActivePermit[], isShort: boolean) => {
    for (let offset = 0; offset < group.length; offset += input.renewBatchMax) {
      await input.renewBatch(group.slice(offset, offset + input.renewBatchMax), isShort);
    }
  };
  try {
    await verifyGroup(activeSweep, false);
    await verifyGroup(activeShort, true);
    if (input.hasPendingRecovery()) await input.flushRecovery();
  } catch (error) {
    for (const p of activeSweep) p.renewing = false;
    for (const p of activeShort) {
      p.renewing = false;
      if (!p.released) input.scheduleShortRenew(p);
    }
    throw error;
  }
}
