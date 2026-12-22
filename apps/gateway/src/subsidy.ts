import type { CatalogModelRoute, ParsedFallbackSubsidyPolicy } from "./snapshot.ts";

const ROLLING_HOUR_MS = 3_600_000;

type SubsidyEntry = {
  readonly atMs: number;
  readonly atoms: bigint;
};

export type ActiveFallbackSubsidy = {
  readonly policy: ParsedFallbackSubsidyPolicy;
  readonly budgetKey: string;
};

export type SubsidyBudgetTracker = {
  getHourlyUsedAtoms(budgetKey: string, atMs?: number): bigint;
  canAbsorb(
    policy: ParsedFallbackSubsidyPolicy,
    budgetKey: string,
    diffAtoms: bigint,
    atMs?: number,
  ): boolean;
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

  function pruneAndSum(
    budgetKey: string,
    currentMs: number,
  ): { entries: SubsidyEntry[]; used: bigint } {
    const existing = buckets.get(budgetKey);
    if (!existing || existing.length === 0) {
      return { entries: [], used: 0n };
    }
    const cutoff = currentMs - ROLLING_HOUR_MS;
    let firstValid = 0;
    while (firstValid < existing.length && existing[firstValid]!.atMs <= cutoff) {
      firstValid += 1;
    }
    if (firstValid > 0) {
      existing.splice(0, firstValid);
    }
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

  return {
    getHourlyUsedAtoms(budgetKey: string, atMs?: number): bigint {
      return pruneAndSum(budgetKey, atMs ?? nowMs()).used;
    },

    canAbsorb(
      policy: ParsedFallbackSubsidyPolicy,
      budgetKey: string,
      diffAtoms: bigint,
      atMs?: number,
    ): boolean {
      if (!policy.enabled || diffAtoms <= 0n) return false;
      if (diffAtoms > policy.maxSubsidyPerRequestAtoms) return false;
      const used = pruneAndSum(budgetKey, atMs ?? nowMs()).used;
      return used + diffAtoms <= policy.maxSubsidyPerHourAtoms;
    },

    tryConsume(
      policy: ParsedFallbackSubsidyPolicy,
      budgetKey: string,
      diffAtoms: bigint,
      atMs?: number,
    ): bigint {
      if (!policy.enabled || diffAtoms <= 0n) return 0n;
      if (diffAtoms > policy.maxSubsidyPerRequestAtoms) return 0n;
      const currentMs = atMs ?? nowMs();
      const { entries, used } = pruneAndSum(budgetKey, currentMs);
      if (used + diffAtoms > policy.maxSubsidyPerHourAtoms) return 0n;
      if (entries.length === 0) {
        buckets.set(budgetKey, [{ atMs: currentMs, atoms: diffAtoms }]);
      } else {
        entries.push({ atMs: currentMs, atoms: diffAtoms });
      }
      return diffAtoms;
    },

    clear(): void {
      buckets.clear();
    },
  };
}
