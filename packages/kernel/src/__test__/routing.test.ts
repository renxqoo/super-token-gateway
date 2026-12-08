import { describe, expect, test } from "bun:test";
import {
  capacityHeadroomFactor,
  computeSampleQuantile,
  emptyTtftBuckets,
  estimateTtftQuantileMs,
  evaluateMarginGuard,
  expandAdaptiveRoutingPreset,
  mergeTtftBuckets,
  resolveMarginGuardRule,
  slowStartWeightFactor,
  ttftBucketIndex,
  weightedHrwRank,
} from "../routing.ts";

describe("routing kernel math", () => {
  test("histogram buckets merge and estimate quantiles accurately", () => {
    const a = emptyTtftBuckets();
    const b = emptyTtftBuckets();
    for (let i = 0; i < 50; i++) a[ttftBucketIndex(400)]! += 1;
    for (let i = 0; i < 40; i++) a[ttftBucketIndex(1500)]! += 1;
    for (let i = 0; i < 10; i++) b[ttftBucketIndex(4500)]! += 1;
    const merged = mergeTtftBuckets([...a], b);
    expect(estimateTtftQuantileMs(emptyTtftBuckets(), 0.5)).toBeNull();
    const p50 = estimateTtftQuantileMs(merged, 0.5)!;
    const p95 = estimateTtftQuantileMs(merged, 0.95)!;
    expect(p50).toBeGreaterThanOrEqual(200);
    expect(p50).toBeLessThanOrEqual(500);
    expect(p95).toBeGreaterThanOrEqual(3000);
    expect(p95).toBeLessThanOrEqual(5000);
  });

  test("weighted HRW ranking is deterministic across calls and minimally disruptive on removal", () => {
    const pool = [
      { id: "ch-a", weight: 2 },
      { id: "ch-b", weight: 2 },
      { id: "ch-c", weight: 2 },
    ];
    const r1 = weightedHrwRank("acct:model:fp:abc", pool).map((c) => c.id);
    const r2 = weightedHrwRank("acct:model:fp:abc", pool).map((c) => c.id);
    expect(r1).toEqual(r2);

    const winnersFull = new Map<string, string>();
    const withoutC = pool.filter((c) => c.id !== "ch-c");
    let preserved = 0;
    let nonCTotal = 0;
    for (let i = 0; i < 200; i++) {
      const key = `acct:model:sid:${i}`;
      const topFull = weightedHrwRank(key, pool)[0]!.id;
      winnersFull.set(key, topFull);
      if (topFull !== "ch-c") {
        nonCTotal++;
        if (weightedHrwRank(key, withoutC)[0]!.id === topFull) preserved++;
      }
    }
    expect(preserved).toBe(nonCTotal);
  });

  test("weighted HRW gives each candidate a first-pick share proportional to its weight", () => {
    const pool = [
      { id: "ch-heavy", weight: 3 },
      { id: "ch-light", weight: 1 },
    ];
    const keys = 8_000;
    let heavyWins = 0;
    for (let i = 0; i < keys; i++) {
      if (weightedHrwRank(`acct-${i % 97}:model:fp:${i}`, pool)[0]!.id === "ch-heavy") heavyWins++;
    }
    const share = heavyWins / keys;
    expect(share).toBeGreaterThan(0.72);
    expect(share).toBeLessThan(0.78);
  });

  test("slowStartWeightFactor ramps from minWeight to 1 across window", () => {
    expect(slowStartWeightFactor(0, 60_000, 0.1, 1)).toBeCloseTo(0.1, 5);
    expect(slowStartWeightFactor(30_000, 60_000, 0.1, 1)).toBeCloseTo(0.5, 5);
    expect(slowStartWeightFactor(60_000, 60_000, 0.1, 1)).toBe(1);
    expect(slowStartWeightFactor(90_000, 60_000, 0.1, 1)).toBe(1);
  });

  test("margin guard: no_loss blocks any loss beyond max_loss_bps of the customer price", () => {
    const strict = resolveMarginGuardRule({ default_mode: "no_loss" }, null);
    expect(
      evaluateMarginGuard({
        rule: strict,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 80n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 0n });
    expect(
      evaluateMarginGuard({
        rule: strict,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 101n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 1n, reason: "no_loss_exceeded" });

    const tenPercent = resolveMarginGuardRule(
      { default_mode: "no_loss", max_loss_bps: 1_000 },
      null,
    );
    expect(
      evaluateMarginGuard({
        rule: tenPercent,
        estimatedCustomerAtoms: 1_000n,
        estimatedSupplierAtoms: 1_100n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 100n });
    expect(
      evaluateMarginGuard({
        rule: tenPercent,
        estimatedCustomerAtoms: 1_000n,
        estimatedSupplierAtoms: 1_101n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 101n, reason: "no_loss_exceeded" });
  });

  test("margin guard: budgeted_subsidy caps the per-request loss and customer groups override the default mode", () => {
    const policy = {
      default_mode: "budgeted_subsidy" as const,
      max_loss_per_request_atoms: "50",
      max_loss_per_hour_atoms: "120",
      customer_group_overrides: {
        vip: { mode: "availability_first" as const },
        free: { mode: "no_loss" as const },
      },
    };
    const standard = resolveMarginGuardRule(policy, "standard");
    expect(standard.maxLossPerHourAtoms).toBe(120n);
    expect(
      evaluateMarginGuard({
        rule: standard,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 150n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 50n });
    expect(
      evaluateMarginGuard({
        rule: standard,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 151n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 51n, reason: "per_request_subsidy_exceeded" });
    expect(
      evaluateMarginGuard({
        rule: resolveMarginGuardRule(policy, "vip"),
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 500n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 400n });
    expect(
      evaluateMarginGuard({
        rule: resolveMarginGuardRule(policy, "free"),
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 120n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 20n, reason: "no_loss_exceeded" });
  });

  test("property: weightedHrwRank excludes non-positive/non-finite weights and preserves order independence", () => {
    const base = [
      { id: "ch-a", weight: 10 },
      { id: "ch-b", weight: 20 },
      { id: "ch-c", weight: 0 },
      { id: "ch-d", weight: -5 },
      { id: "ch-e", weight: Number.NaN },
      { id: "ch-f", weight: Number.POSITIVE_INFINITY },
    ];
    for (let i = 0; i < 40; i++) {
      const key = `acct:model:k:${i}`;
      const forward = weightedHrwRank(key, base).map((c) => c.id);
      const reversed = weightedHrwRank(key, [...base].reverse()).map((c) => c.id);
      expect(forward).toEqual(reversed);
      expect(forward.sort()).toEqual(["ch-a", "ch-b"]);
    }
  });

  test("property: computeSampleQuantile is bounded, monotonic in q, and permutation invariant", () => {
    expect(computeSampleQuantile([], 0.5)).toBeNull();
    expect(computeSampleQuantile([Number.NaN, Number.POSITIVE_INFINITY], 0.5)).toBeNull();
    expect(computeSampleQuantile([42], 0.99)).toBe(42);
    const sets = [
      [10, 20, 30, 40, 50, 60, 70, 80, 90, 100],
      [900, 15, 22, 18, 25, 19, 14, 21, 5000, 17],
      [5, 5, 5, 5, 5],
    ];
    for (const samples of sets) {
      const reversed = [...samples].reverse();
      const min = Math.min(...samples);
      const max = Math.max(...samples);
      expect(computeSampleQuantile(samples, 0)).toBe(min);
      expect(computeSampleQuantile(samples, 1)).toBe(max);
      let prev = -Infinity;
      for (const q of [0, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99, 1]) {
        const v1 = computeSampleQuantile(samples, q)!;
        const v2 = computeSampleQuantile(reversed, q)!;
        expect(v1).toBe(v2);
        expect(v1).toBeGreaterThanOrEqual(min);
        expect(v1).toBeLessThanOrEqual(max);
        expect(v1).toBeGreaterThanOrEqual(prev);
        prev = v1;
      }
    }
    expect(computeSampleQuantile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.5)).toBe(55);
    expect(computeSampleQuantile([10, 20, 30, 40, 50, 60, 70, 80, 90, 100], 0.1)).toBe(19);
  });

  test("property: capacityHeadroomFactor stays 1 up to 50% load, tapers monotonically, and hits 0 at saturation", () => {
    expect(capacityHeadroomFactor(0)).toBe(1);
    expect(capacityHeadroomFactor(0.5)).toBe(1);
    expect(capacityHeadroomFactor(1)).toBe(0);
    expect(capacityHeadroomFactor(1.5)).toBe(0);
    let prev = 1;
    for (const u of [0.55, 0.65, 0.75, 0.85, 0.95, 0.99]) {
      const factor = capacityHeadroomFactor(u);
      expect(factor).toBeLessThanOrEqual(prev);
      expect(factor).toBeGreaterThanOrEqual(0.05);
      expect(factor).toBeLessThan(1);
      prev = factor;
    }
  });

  test("expandAdaptiveRoutingPreset resolves aliases canonically with explicit execution_policy and overrides", () => {
    expect(expandAdaptiveRoutingPreset("balanced")).toEqual(
      expandAdaptiveRoutingPreset("agent_cache_shield"),
    );
    expect(expandAdaptiveRoutingPreset("profit_first")).toEqual(
      expandAdaptiveRoutingPreset("strict_margin"),
    );
    expect(expandAdaptiveRoutingPreset("sla_first")).toEqual(
      expandAdaptiveRoutingPreset("vip_availability"),
    );
    const balanced = expandAdaptiveRoutingPreset("balanced", {
      operations: ["chat"],
      context_window_fallbacks: ["long-ctx"],
    });
    expect(balanced.execution_policy).toBe("protected");
    expect(balanced.operations).toEqual(["chat"]);
    expect(balanced.margin_guard?.default_mode).toBe("budgeted_subsidy");
    expect(balanced.margin_guard?.max_loss_per_request_atoms).toBe("50000000000000000");
    expect(balanced.margin_guard?.max_loss_per_hour_atoms).toBe("20000000000000000000");
    expect(balanced.context_window_fallbacks).toEqual(["long-ctx"]);
  });
});
