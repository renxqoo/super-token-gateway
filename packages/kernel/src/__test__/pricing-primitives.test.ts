import { describe, expect, test } from "bun:test";
import {
  applyCostMultiplierBps,
  compileRatingPlan,
  compileSnapshot,
  evaluateSnapshotAtoms,
  evaluateSnapshotBreakdown,
  formatAtomsToDecimal,
  formatDecimalRational,
  gcdBigInt,
  normalizeUsageForSnapshot,
  parseRateStringToRational,
  resolvePricingSnapshot,
  type PricingSnapshot,
  type RateCard,
} from "../index.ts";

const RATED_AT = "2026-12-22T12:00:00.000Z";

describe("kernel shared pricing primitives and precision regressions", () => {
  test("symptom: compileSnapshot multiplies min/max charge atoms by nominal fx_rate without decimal scaling when atom_fx_rate is absent", () => {
    const legacySnapshot: PricingSnapshot = {
      version: 1,
      rated_at: RATED_AT,
      side: "CUSTOMER",
      currency: "POINTS",
      base_currency: "USD",
      base_currency_decimals: 9,
      rate_card_id: "rc-usd-min-max",
      basis: "PROVIDER_USAGE",
      effective_card: {
        id: "rc-usd-min-max",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        model: "m",
        operation: "chat",
        rates: { input_tokens: { numerator: "1", denominator: "1" } },
        ceilings: { input_tokens: "1000000000" },
        min_charge_atoms: "1000000000",
        max_charge_atoms: "2000000000",
      },
      matched_matrix_index: null,
      applied_modifiers: [],
      fx_version_id: "fx-usd-points",
      fx_rate: { numerator: "500", denominator: "1" },
      combined_multiplier: { numerator: "1", denominator: "2" },
    };

    const compiled = compileSnapshot(legacySnapshot);
    expect(compiled.effectiveMinChargeAtoms).toBe(500_000_000n);
    expect(compiled.effectiveMaxChargeAtoms).toBe(1_000_000_000n);
    expect(evaluateSnapshotAtoms(legacySnapshot, { input_tokens: "1" })).toBe(500_000_000n);
    expect(evaluateSnapshotAtoms(legacySnapshot, { input_tokens: "10000000000" })).toBe(
      1_000_000_000n,
    );
  });

  test("normalizeUsageForSnapshot aligns cache-write granularity and defaults reasoning_tokens without mutating unrelated usage", () => {
    const splitCard: RateCard = {
      id: "rc-split",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "claude",
      operation: "messages",
      rates: {
        input_tokens: { numerator: "3", denominator: "1" },
        output_tokens: { numerator: "15", denominator: "1" },
        cache_write_5m_tokens: { numerator: "4", denominator: "1" },
        cache_write_1h_tokens: { numerator: "6", denominator: "1" },
      },
      reasoning_rate: { numerator: "20", denominator: "1" },
      ceilings: {
        input_tokens: "10000",
        output_tokens: "4000",
        cache_write_5m_tokens: "10000",
        cache_write_1h_tokens: "10000",
      },
    };
    const aggCard: RateCard = {
      id: "rc-agg",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt",
      operation: "chat",
      rates: {
        input_tokens: { numerator: "3", denominator: "1" },
        cache_write_tokens: { numerator: "4", denominator: "1" },
      },
      ceilings: { input_tokens: "10000", cache_write_tokens: "10000" },
    };
    const plan = compileRatingPlan({ rateCards: [splitCard, aggCard] });
    const splitSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "claude",
        operation: "messages",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );
    const aggSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "gpt",
        operation: "chat",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );

    expect(
      normalizeUsageForSnapshot(splitSnap, {
        input_tokens: "100",
        output_tokens: "50",
        cache_write_tokens: "200",
      }),
    ).toEqual({
      input_tokens: "100",
      output_tokens: "50",
      cache_write_tokens: "200",
      cache_write_5m_tokens: "200",
      cache_write_1h_tokens: "0",
      reasoning_tokens: "0",
    });

    expect(
      normalizeUsageForSnapshot(aggSnap, {
        input_tokens: "100",
        cache_write_5m_tokens: "120",
        cache_write_1h_tokens: "80",
      }),
    ).toEqual({
      input_tokens: "100",
      cache_write_5m_tokens: "120",
      cache_write_1h_tokens: "80",
      cache_write_tokens: "200",
    });

    const alreadyClean = { input_tokens: "100", cache_write_tokens: "50" };
    expect(normalizeUsageForSnapshot(aggSnap, alreadyClean)).toBe(alreadyClean);
  });

  test("evaluateSnapshotAtoms and evaluateSnapshotBreakdown accept EvaluateSnapshotOptions alongside inputCharacters string", () => {
    const formulaCard: RateCard = {
      id: "rc-opt-formula",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "custom-m",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "10000" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "step_fee = req.steps * 0.01; extra = custom.gpu_sec * 0.05; step_fee + extra",
        custom_extractors: [
          { name: "gpu_sec", source: "response", path: "usage.gpu_sec", ceiling: "60" },
        ],
      },
    };
    const charCard: RateCard = {
      id: "rc-chars",
      side: "CUSTOMER",
      currency: "USD",
      basis: "INPUT_CHARACTERS",
      model: "tts",
      operation: "speech",
      rates: { characters: { numerator: "2", denominator: "1" } },
      ceilings: { characters: "10000" },
    };
    const plan = compileRatingPlan({ rateCards: [formulaCard, charCard] });
    const formulaSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "custom-m",
      operation: "chat",
      currency: "USD",
      rated_at: RATED_AT,
    });
    const charSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "tts",
      operation: "speech",
      currency: "USD",
      rated_at: RATED_AT,
    });

    const opts = { requestMetrics: { steps: "4" }, customMetrics: { gpu_sec: "2" } };
    expect(evaluateSnapshotAtoms(formulaSnap, {}, opts)).toBe(140_000_000n);
    const breakdown = evaluateSnapshotBreakdown(formulaSnap, {}, opts);
    expect(breakdown.total_atoms).toBe(140_000_000n);
    expect(breakdown.components).toHaveLength(2);
    expect(evaluateSnapshotAtoms(charSnap, {}, "25")).toBe(50n);
    expect(evaluateSnapshotBreakdown(charSnap, {}, "25").total_atoms).toBe(50n);
  });

  test("applyCostMultiplierBps applies exact ceiling scaling, handles boundaries, and rejects non-integer bps", () => {
    expect(applyCostMultiplierBps(0n, 8_000)).toBe(0n);
    expect(applyCostMultiplierBps(100n, 10_000)).toBe(100n);
    expect(applyCostMultiplierBps(100n, 0)).toBe(0n);
    expect(applyCostMultiplierBps(100n, -500)).toBe(0n);
    expect(applyCostMultiplierBps(1n, 8_000)).toBe(1n);
    expect(applyCostMultiplierBps(10_000n, 8_000)).toBe(8_000n);
    expect(applyCostMultiplierBps(10_001n, 8_000)).toBe(8_001n);
    expect(applyCostMultiplierBps(100n, 12_500)).toBe(125n);
    expect(() => applyCostMultiplierBps(100n, Number.NaN)).toThrow(RangeError);
    expect(() => applyCostMultiplierBps(100n, 1.5)).toThrow(RangeError);
  });

  test("symptom: formatAtomsToDecimal with fixedDecimals NaN produces trailing dot like '1.'", () => {
    expect(formatAtomsToDecimal("1000000000", { currency: "USD", fixedDecimals: Number.NaN })).toBe(
      "1.000000000",
    );
    expect(
      formatAtomsToDecimal("1000000000", {
        currency: "USD",
        fixedDecimals: Number.POSITIVE_INFINITY,
      }),
    ).toBe("1.000000000");
    expect(
      formatAtomsToDecimal("1000000000", {
        currency: "USD",
        fixedDecimals: Number.NEGATIVE_INFINITY,
      }),
    ).toBe("1.000000000");
    expect(
      formatAtomsToDecimal("1200000000", {
        currency: "USD",
        trimTrailingZeros: true,
        minDecimals: Number.NaN,
      }),
    ).toBe("1.2");
  });

  test("gcdBigInt, parseRateStringToRational, and formatDecimalRational handle exact rationals cleanly", () => {
    expect(gcdBigInt(48n, 18n)).toBe(6n);
    expect(gcdBigInt(0n, 0n)).toBe(1n);
    expect(parseRateStringToRational("3.5")).toEqual({ numerator: 7n, denominator: 2n });
    expect(parseRateStringToRational(" 2/6 ")).toEqual({ numerator: 1n, denominator: 3n });
    expect(parseRateStringToRational("0.0000000000000000001")).toEqual({
      numerator: 1n,
      denominator: 10n ** 19n,
    });
    expect(parseRateStringToRational("-1")).toBeNull();
    expect(parseRateStringToRational("1/0")).toBeNull();
    expect(parseRateStringToRational("1/2/3")).toBeNull();
    expect(parseRateStringToRational("")).toBeNull();
    expect(formatDecimalRational({ numerator: 1n, denominator: 10n ** 19n }, 18)).toBe(
      `1/${(10n ** 19n).toString()}`,
    );
    expect(formatDecimalRational({ numerator: 15n, denominator: 10n }, 18)).toBe("1.5");
  });
});
