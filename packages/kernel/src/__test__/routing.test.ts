import { describe, expect, test } from "bun:test";
import {
  adaptiveHeaderGraceMs,
  canonicalAdaptiveRoutingPresetId,
  capacityHeadroomFactor,
  computeFallbackExpectedLoss,
  computeSampleQuantile,
  emptyTtftBuckets,
  estimateTtftQuantileMs,
  evaluateFallbackMargin,
  expandAdaptiveRoutingPreset,
  hashStringHex16,
  mergeTtftBuckets,
  resolveFallbackMarginRule,
  routingProfileExponents,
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
    expect(hashStringHex16("same")).toBe(hashStringHex16("same"));
    expect(hashStringHex16("same")).not.toBe(hashStringHex16("different"));
  });

  test("slowStartWeightFactor ramps from minWeight to 1 across window", () => {
    expect(slowStartWeightFactor(0, 60_000, 0.1, 1)).toBeCloseTo(0.1, 5);
    expect(slowStartWeightFactor(30_000, 60_000, 0.1, 1)).toBeCloseTo(0.5, 5);
    expect(slowStartWeightFactor(60_000, 60_000, 0.1, 1)).toBe(1);
    expect(slowStartWeightFactor(90_000, 60_000, 0.1, 1)).toBe(1);
  });

  test("adaptiveHeaderGraceMs clamps within 5s..15s and stays under firstContentTimeoutMs", () => {
    expect(adaptiveHeaderGraceMs(null, 60_000)).toBe(10_000);
    expect(adaptiveHeaderGraceMs(1000, 60_000)).toBe(5_000);
    expect(adaptiveHeaderGraceMs(8000, 60_000)).toBe(12_000);
    expect(adaptiveHeaderGraceMs(25_000, 60_000)).toBe(15_000);
    expect(adaptiveHeaderGraceMs(8000, 4_000)).toBe(3_200);
  });

  test("evaluateFallbackMargin enforces no_loss, budgeted_subsidy, availability_first, and group overrides", () => {
    const policy = {
      default_mode: "budgeted_subsidy" as const,
      max_loss_per_request_atoms: "50",
      max_loss_per_hour_atoms: "120",
      customer_group_overrides: {
        vip: { mode: "availability_first" as const },
        free: { mode: "no_loss" as const },
      },
    };
    expect(computeFallbackExpectedLoss(100n, 80n)).toBe(0n);
    expect(computeFallbackExpectedLoss(100n, 140n)).toBe(40n);

    expect(
      evaluateFallbackMargin({
        rule: resolveFallbackMarginRule(undefined, null),
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 101n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 1n, reason: "no_loss_exceeded" });

    expect(
      evaluateFallbackMargin({
        rule: resolveFallbackMarginRule(policy, "free"),
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 120n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 20n, reason: "no_loss_exceeded" });

    expect(
      evaluateFallbackMargin({
        rule: resolveFallbackMarginRule(policy, "vip"),
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 500n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 400n, consumesSubsidy: false });

    const stdRule = resolveFallbackMarginRule(policy, "standard");
    expect(
      evaluateFallbackMargin({
        rule: stdRule,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 160n,
        currentHourLossAtoms: 0n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 60n, reason: "per_request_subsidy_exceeded" });
    expect(
      evaluateFallbackMargin({
        rule: stdRule,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 140n,
        currentHourLossAtoms: 90n,
      }),
    ).toEqual({ allowed: false, expectedLossAtoms: 40n, reason: "hourly_subsidy_exceeded" });
    expect(
      evaluateFallbackMargin({
        rule: stdRule,
        estimatedCustomerAtoms: 100n,
        estimatedSupplierAtoms: 140n,
        currentHourLossAtoms: 80n,
      }),
    ).toEqual({ allowed: true, expectedLossAtoms: 40n, consumesSubsidy: true });

    expect(routingProfileExponents("cost_first").cost).toBeGreaterThan(
      routingProfileExponents("balanced").cost,
    );
  });

  test("computeSampleQuantile is order-invariant, monotone, and exact on boundary quantiles", () => {
    expect(computeSampleQuantile([], 0.5)).toBeNull();
    expect(computeSampleQuantile([42], 0.99)).toBe(42);
    const samples = [10, 20, 30, 40, 50, 60, 70, 80, 90, 100];
    const reversed = [...samples].reverse();
    let prev = -Infinity;
    for (const q of [0, 0.01, 0.1, 0.25, 0.5, 0.75, 0.9, 0.95, 0.99, 1]) {
      const v1 = computeSampleQuantile(samples, q)!;
      const v2 = computeSampleQuantile(reversed, q)!;
      expect(v1).toBe(v2);
      expect(v1).toBeGreaterThanOrEqual(prev);
      prev = v1;
    }
    expect(computeSampleQuantile(samples, 0.5)).toBe(55);
    expect(computeSampleQuantile(samples, 0.1)).toBe(19);
  });

  test("capacityHeadroomFactor stays 1 up to 50% load, tapers monotonically, and hits 0 at saturation", () => {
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

  test("expandAdaptiveRoutingPreset resolves aliases canonically with explicit overrides", () => {
    expect(canonicalAdaptiveRoutingPresetId("balanced")).toBe("agent_cache_shield");
    expect(canonicalAdaptiveRoutingPresetId("profit_first")).toBe("strict_margin");
    expect(canonicalAdaptiveRoutingPresetId("sla_first")).toBe("vip_availability");
    expect(expandAdaptiveRoutingPreset("balanced")).toEqual(
      expandAdaptiveRoutingPreset("agent_cache_shield"),
    );
    expect(expandAdaptiveRoutingPreset("profit_first")).toEqual(
      expandAdaptiveRoutingPreset("strict_margin"),
    );
    expect(expandAdaptiveRoutingPreset("sla_first")).toEqual(
      expandAdaptiveRoutingPreset("vip_availability"),
    );
    const customized = expandAdaptiveRoutingPreset("balanced", {
      first_content_target_ms: 900,
      context_window_fallbacks: ["gpt-4o-long"],
    });
    expect(customized).toMatchObject({
      mode: "active",
      execution_policy: "protected",
      profile: "balanced",
      first_content_target_ms: 900,
      cache_affinity_min_tokens: 4096,
      context_window_fallbacks: ["gpt-4o-long"],
      fallback_margin_policy: { default_mode: "budgeted_subsidy" },
    });
  });

  test("property: quantile, headroom, and slow-start curves preserve monotonicity and bounds over randomized inputs", () => {
    let seed = 20261209;
    const next = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed / 0x100000000;
    };
    const qs = [0, 0.05, 0.25, 0.5, 0.75, 0.9, 0.99, 1];
    for (let trial = 0; trial < 80; trial++) {
      const len = 1 + Math.floor(next() * 25);
      const samples = Array.from({ length: len }, () => Math.floor(next() * 10_000));
      const shuffled = [...samples].sort(() => next() - 0.5);
      const min = Math.min(...samples);
      const max = Math.max(...samples);
      let prev = -Infinity;
      for (const q of qs) {
        const a = computeSampleQuantile(samples, q)!;
        const b = computeSampleQuantile(shuffled, q)!;
        expect(a).toBeCloseTo(b, 9);
        expect(a).toBeGreaterThanOrEqual(min);
        expect(a).toBeLessThanOrEqual(max);
        expect(a).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = a;
      }
      const buckets = emptyTtftBuckets();
      for (const s of samples) buckets[ttftBucketIndex(s)]! += 1;
      let prevBucket = -Infinity;
      for (const q of [0.1, 0.5, 0.9, 0.99]) {
        const est = estimateTtftQuantileMs(buckets, q)!;
        expect(est).toBeGreaterThanOrEqual(prevBucket);
        prevBucket = est;
      }
    }
    for (let i = 0; i < 100; i++) {
      const u1 = next() * 1.5;
      const u2 = u1 + next() * 0.5;
      const f1 = capacityHeadroomFactor(u1);
      const f2 = capacityHeadroomFactor(u2);
      expect(f1).toBeGreaterThanOrEqual(f2);
      expect(f1).toBeGreaterThanOrEqual(0);
      expect(f1).toBeLessThanOrEqual(1);
      if (u1 < 1) expect(f1).toBeGreaterThanOrEqual(0.05);
      if (u1 >= 1) expect(f1).toBe(0);
    }
    for (const minW of [0.05, 0.1, 0.25, 0.5]) {
      let prev = 0;
      for (const elapsed of [0, 5_000, 15_000, 30_000, 60_000, 120_000]) {
        const w = slowStartWeightFactor(elapsed, 60_000, minW, 1.5);
        expect(w).toBeGreaterThanOrEqual(prev);
        expect(w).toBeGreaterThanOrEqual(minW - 1e-9);
        expect(w).toBeLessThanOrEqual(1);
        prev = w;
      }
    }
  });
});
