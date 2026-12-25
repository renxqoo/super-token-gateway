import type { CatalogModelRoute, ParsedFallbackSubsidyPolicy } from "./snapshot.ts";

const ROLLING_HOUR_MS = 3_600_000;
const MAX_BUCKETS = 4096;

type SubsidyEntry = {
  readonly atMs: number;
  readonly atoms: bigint;
};

export type ActiveFallbackSubsidy = {
  readonly policy: ParsedFallbackSubsidyPolicy;
  readonly budgetKey: string;
};

export type SubsidyReservationToken = {
  readonly id: string;
  readonly budgetKey: string;
  readonly amountAtoms: bigint;
  readonly policy: ParsedFallbackSubsidyPolicy;
};

export type SubsidyBudgetTracker = {
  getHourlyUsedAtoms(budgetKey: string, atMs?: number): bigint;
  canAbsorb(
    policy: ParsedFallbackSubsidyPolicy,
    budgetKey: string,
    diffAtoms: bigint,
    atMs?: number,
  ): boolean;
  tryReserve(
    budgetKey: string,
    amountAtoms: bigint,
    policy: ParsedFallbackSubsidyPolicy,
    atMs?: number,
  ): SubsidyReservationToken | null;
  release(token: SubsidyReservationToken | null | undefined): void;
  settle(
    token: SubsidyReservationToken | null | undefined,
    actualSubsidyAtoms: bigint,
    atMs?: number,
  ): bigint;
  tryConsume(
    policy: ParsedFallbackSubsidyPolicy,
    budgetKey: string,
    diffAtoms: bigint,
    atMs?: number,
  ): bigint;
  clear(): void;
};

export function resolveActiveFallbackSubsidy(
  primaryRoute: CatalogModelRoute,
  actualRoute: CatalogModelRoute,
  organizationId: string,
): ActiveFallbackSubsidy | null {
  if (primaryRoute.id === actualRoute.id) return null;
  if (actualRoute.fallbackSubsidyPolicy?.enabled) {
    return {
      policy: actualRoute.fallbackSubsidyPolicy,
      budgetKey: `${actualRoute.id}:${organizationId}`,
    };
  }
  if (primaryRoute.fallbackSubsidyPolicy?.enabled) {
    return {
      policy: primaryRoute.fallbackSubsidyPolicy,
      budgetKey: `${primaryRoute.id}:${organizationId}`,
    };
  }
  return null;
}

export function createSubsidyBudgetTracker(nowMs: () => number): SubsidyBudgetTracker {
  const buckets = new Map<string, SubsidyEntry[]>();
  const pendingByKey = new Map<string, Map<string, bigint>>();
  let seq = 0;
  let ops = 0;

  function pruneEntries(entries: SubsidyEntry[], cutoff: number): void {
    let firstValid = 0;
    while (firstValid < entries.length && entries[firstValid]!.atMs <= cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      entries.splice(0, firstValid);
    }
  }

  function pruneAllBuckets(currentMs: number): void {
    const cutoff = currentMs - ROLLING_HOUR_MS;
    for (const [key, entries] of buckets) {
      pruneEntries(entries, cutoff);
      if (entries.length === 0) {
        buckets.delete(key);
      }
    }
    if (buckets.size > MAX_BUCKETS) {
      for (const key of buckets.keys()) {
        if (buckets.size <= MAX_BUCKETS) break;
        if (pendingByKey.has(key)) continue;
        buckets.delete(key);
      }
    }
  }

  function pruneAndSum(
    budgetKey: string,
    currentMs: number,
  ): { entries: SubsidyEntry[]; used: bigint } {
    const existing = buckets.get(budgetKey);
    if (!existing || existing.length === 0) {
      return { entries: [], used: 0n };
    }
    pruneEntries(existing, currentMs - ROLLING_HOUR_MS);
    if (existing.length === 0) {
      buckets.delete(budgetKey);
      return { entries: [], used: 0n };
    }
    let used = 0n;
    for (let i = 0; i < existing.length; i++) {
      used += existing[i]!.atoms;
    }
    return { entries: existing, used };
  }

  function sumPending(budgetKey: string): bigint {
    const map = pendingByKey.get(budgetKey);
    if (!map || map.size === 0) return 0n;
    let total = 0n;
    for (const amt of map.values()) total += amt;
    return total;
  }

  function appendSettled(
    budgetKey: string,
    entries: SubsidyEntry[],
    currentMs: number,
    atoms: bigint,
  ): void {
    if (entries.length === 0) {
      buckets.set(budgetKey, [{ atMs: currentMs, atoms }]);
    } else {
      entries.push({ atMs: currentMs, atoms });
    }
    if ((++ops & 255) === 0 || buckets.size > MAX_BUCKETS) {
      pruneAllBuckets(currentMs);
    }
  }

  return {
    getHourlyUsedAtoms(budgetKey: string, atMs?: number): bigint {
      return pruneAndSum(budgetKey, atMs ?? nowMs()).used + sumPending(budgetKey);
    },

    canAbsorb(
      policy: ParsedFallbackSubsidyPolicy,
      budgetKey: string,
      diffAtoms: bigint,
      atMs?: number,
    ): boolean {
      if (!policy.enabled || diffAtoms <= 0n) return false;
      if (diffAtoms > policy.maxSubsidyPerRequestAtoms) return false;
      const currentMs = atMs ?? nowMs();
      const used = pruneAndSum(budgetKey, currentMs).used + sumPending(budgetKey);
      return used + diffAtoms <= policy.maxSubsidyPerHourAtoms;
    },

    tryReserve(
      budgetKey: string,
      amountAtoms: bigint,
      policy: ParsedFallbackSubsidyPolicy,
      atMs?: number,
    ): SubsidyReservationToken | null {
      if (!policy.enabled || amountAtoms <= 0n) return null;
      if (amountAtoms > policy.maxSubsidyPerRequestAtoms) return null;
      const currentMs = atMs ?? nowMs();
      if ((++ops & 255) === 0 || buckets.size > MAX_BUCKETS) {
        pruneAllBuckets(currentMs);
      }
      const used = pruneAndSum(budgetKey, currentMs).used + sumPending(budgetKey);
      if (used + amountAtoms > policy.maxSubsidyPerHourAtoms) return null;
      const id = String(++seq);
      let keyMap = pendingByKey.get(budgetKey);
      if (!keyMap) {
        keyMap = new Map<string, bigint>();
        pendingByKey.set(budgetKey, keyMap);
      }
      keyMap.set(id, amountAtoms);
      return { id, budgetKey, amountAtoms, policy };
    },

    release(token: SubsidyReservationToken | null | undefined): void {
      if (!token) return;
      const keyMap = pendingByKey.get(token.budgetKey);
      if (!keyMap) return;
      keyMap.delete(token.id);
      if (keyMap.size === 0) {
        pendingByKey.delete(token.budgetKey);
      }
    },

    settle(
      token: SubsidyReservationToken | null | undefined,
      actualSubsidyAtoms: bigint,
      atMs?: number,
    ): bigint {
      if (!token) return 0n;
      const keyMap = pendingByKey.get(token.budgetKey);
      if (!keyMap || !keyMap.delete(token.id)) return 0n;
      if (keyMap.size === 0) {
        pendingByKey.delete(token.budgetKey);
      }
      if (!token.policy.enabled || actualSubsidyAtoms <= 0n) return 0n;
      const currentMs = atMs ?? nowMs();
      const { entries, used } = pruneAndSum(token.budgetKey, currentMs);
      const hourlyHeadroom =
        token.policy.maxSubsidyPerHourAtoms - used - sumPending(token.budgetKey);
      if (hourlyHeadroom <= 0n) return 0n;
      const maxAllowed =
        token.policy.maxSubsidyPerRequestAtoms < hourlyHeadroom
          ? token.policy.maxSubsidyPerRequestAtoms
          : hourlyHeadroom;
      const granted = actualSubsidyAtoms < maxAllowed ? actualSubsidyAtoms : maxAllowed;
      if (granted <= 0n) return 0n;
      appendSettled(token.budgetKey, entries, currentMs, granted);
      return granted;
    },

    tryConsume(
      policy: ParsedFallbackSubsidyPolicy,
      budgetKey: string,
      diffAtoms: bigint,
      atMs?: number,
    ): bigint {
      if (!policy.enabled || diffAtoms <= 0n) return 0n;
      const currentMs = atMs ?? nowMs();
      const { entries, used } = pruneAndSum(budgetKey, currentMs);
      const hourlyHeadroom = policy.maxSubsidyPerHourAtoms - used - sumPending(budgetKey);
      if (hourlyHeadroom <= 0n) return 0n;
      const maxAllowed =
        policy.maxSubsidyPerRequestAtoms < hourlyHeadroom
          ? policy.maxSubsidyPerRequestAtoms
          : hourlyHeadroom;
      const granted = diffAtoms < maxAllowed ? diffAtoms : maxAllowed;
      if (granted <= 0n) return 0n;
      appendSettled(budgetKey, entries, currentMs, granted);
      return granted;
    },

    clear(): void {
      buckets.clear();
      pendingByKey.clear();
    },
  };
}
