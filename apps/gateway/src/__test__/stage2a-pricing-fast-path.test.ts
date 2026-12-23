import { describe, expect, test } from "bun:test";
import type { Usage } from "@gateway/ai/values";
import {
  compileRatingPlan,
  DEFAULT_CURRENCY_DECIMALS,
  evaluateCompiledSnapshotInternal,
  perMillionRateToAtomRational,
  type RateCard,
} from "@gateway/kernel";
import {
  backfillCardCeilings,
  evaluateSnapshotAtoms,
  evaluateSnapshotCost,
  resolveCustomerPricingSnapshot,
} from "../pricing.ts";
import { planUsesCharacterPricing, tryEvaluateFastLinearAtoms } from "../pricing-cache.ts";

const RATED_AT = "2026-06-01T12:00:00.000Z";

describe("Stage 2A: GW-3 FastLinearPlan equivalence for reasoning_tokens and cache_write variants", () => {
  const splitCard: RateCard = backfillCardCeilings({
    id: "rc-split-linear",
    side: "CUSTOMER",
    currency: "CNY",
    basis: "PROVIDER_USAGE",
    model: "split-linear",
    operation: "*",
    rates: {
      input_tokens: { numerator: "3001", denominator: "3" },
      output_tokens: { numerator: "15007", denominator: "7" },
      cached_input_tokens: { numerator: "307", denominator: "3" },
      cache_write_5m_tokens: { numerator: "3751", denominator: "3" },
      cache_write_1h_tokens: { numerator: "6005", denominator: "3" },
    },
    ceilings: {},
    min_charge_atoms: "5000",
    max_charge_atoms: "90000000000",
  });

  const aggCard: RateCard = backfillCardCeilings({
    id: "rc-agg-linear",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "agg-linear",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("2.50", "USD"),
      output_tokens: perMillionRateToAtomRational("10.00", "USD"),
      cached_input_tokens: perMillionRateToAtomRational("0.25", "USD"),
      cache_write_tokens: perMillionRateToAtomRational("3.125", "USD"),
    },
    ceilings: {},
  });

  const single5mCard: RateCard = backfillCardCeilings({
    id: "rc-5m-only",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "five-min-only",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("1.00", "USD"),
      output_tokens: perMillionRateToAtomRational("4.00", "USD"),
      cache_write_5m_tokens: perMillionRateToAtomRational("1.25", "USD"),
    },
    ceilings: {},
  });

  const plainCard: RateCard = backfillCardCeilings({
    id: "rc-plain-linear",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "plain-linear",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("1.20", "USD"),
      output_tokens: perMillionRateToAtomRational("4.80", "USD"),
    },
    ceilings: {},
  });

  const charCard: RateCard = backfillCardCeilings({
    id: "rc-char-model",
    side: "CUSTOMER",
    currency: "USD",
    basis: "INPUT_CHARACTERS",
    model: "char-tts",
    operation: "speech",
    rates: {
      characters: perMillionRateToAtomRational("15.00", "USD"),
    },
    ceilings: {},
  });

  const plan = compileRatingPlan({
    rateCards: [splitCard, aggCard, single5mCard, plainCard, charCard],
    modifiers: [
      {
        id: "mod-frac",
        layer: "PRODUCT",
        kind: "MULTIPLIER",
        stacking: "MULTIPLY",
        priority: 10,
        enabled: true,
        match: { side: "CUSTOMER", model: "split-linear" },
        multiplier: { numerator: "19", denominator: "20" },
      },
    ],
    fxRates: [
      {
        id: "fx-cny-usd",
        base_currency: "CNY",
        quote_currency: "USD",
        rate: { numerator: "100", denominator: "725" },
      },
    ],
    currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
  });

  const splitSnap = resolveCustomerPricingSnapshot({
    plan,
    modelPublicId: "split-linear",
    operation: "messages",
    currency: "USD",
    ratedAtIso: RATED_AT,
    organizationId: "org-1",
  })!;
  const aggSnap = resolveCustomerPricingSnapshot({
    plan,
    modelPublicId: "agg-linear",
    operation: "chat",
    currency: "USD",
    ratedAtIso: RATED_AT,
    organizationId: "org-1",
  })!;
  const single5mSnap = resolveCustomerPricingSnapshot({
    plan,
    modelPublicId: "five-min-only",
    operation: "messages",
    currency: "USD",
    ratedAtIso: RATED_AT,
    organizationId: "org-1",
  })!;
  const plainSnap = resolveCustomerPricingSnapshot({
    plan,
    modelPublicId: "plain-linear",
    operation: "chat",
    currency: "USD",
    ratedAtIso: RATED_AT,
    organizationId: "org-1",
  })!;

  test("handles reasoning_tokens > 0 and cache-write variants on fast path with bit-exact BigInt equality", () => {
    const splitValidCases: Usage[] = [
      { input_tokens: "100", output_tokens: "500", reasoning_tokens: "300" },
      { input_tokens: "100", output_tokens: "500", reasoning_tokens: "500" },
      { input_tokens: "0", output_tokens: "0", reasoning_tokens: "0" },
      {
        input_tokens: "1234",
        output_tokens: "987",
        reasoning_tokens: "432",
        cached_input_tokens: "2048",
        cache_write_tokens: "1500",
        cache_write_5m_tokens: "1000",
        cache_write_1h_tokens: "500",
      },
      {
        input_tokens: "400",
        output_tokens: "200",
        reasoning_tokens: "150",
        cache_write_5m_tokens: "300",
        cache_write_1h_tokens: "0",
      },
      {
        input_tokens: "400",
        output_tokens: "200",
        cache_write_tokens: "750",
      },
      {
        input_tokens: "1",
        output_tokens: "1",
        cache_write_tokens: "0",
        cache_write_5m_tokens: "0",
      },
    ];
    for (const usage of splitValidCases) {
      const fast = tryEvaluateFastLinearAtoms(splitSnap, usage);
      expect(fast).not.toBeNull();
      const exact = evaluateSnapshotCost(splitSnap, usage).total_atoms;
      expect(fast).toBe(exact);
      expect(evaluateSnapshotAtoms(splitSnap, usage)).toBe(exact);
    }

    const aggValidCases: Usage[] = [
      { input_tokens: "500", output_tokens: "800", reasoning_tokens: "600" },
      { input_tokens: "500", output_tokens: "800", cache_write_tokens: "1200" },
      {
        input_tokens: "500",
        output_tokens: "800",
        cache_write_5m_tokens: "400",
        cache_write_1h_tokens: "600",
      },
      { input_tokens: "500", output_tokens: "800", cache_write_5m_tokens: "400" },
      { input_tokens: "500", output_tokens: "800", cache_write_1h_tokens: "600" },
      {
        input_tokens: "500",
        output_tokens: "800",
        cache_write_tokens: "1000",
        cache_write_5m_tokens: "400",
        cache_write_1h_tokens: "600",
      },
    ];
    for (const usage of aggValidCases) {
      const fast = tryEvaluateFastLinearAtoms(aggSnap, usage);
      expect(fast).not.toBeNull();
      const exact = evaluateSnapshotCost(aggSnap, usage).total_atoms;
      expect(fast).toBe(exact);
    }

    const single5mUsage: Usage = {
      input_tokens: "250",
      output_tokens: "300",
      reasoning_tokens: "120",
      cache_write_5m_tokens: "400",
    };
    const fast5m = tryEvaluateFastLinearAtoms(single5mSnap, single5mUsage);
    expect(fast5m).not.toBeNull();
    expect(fast5m).toBe(
      evaluateCompiledSnapshotInternal(single5mSnap, single5mUsage, {
        collectBreakdown: false,
        requireRatedDimensions: false,
      }).total_atoms,
    );

    const plainUsage: Usage = {
      input_tokens: "333",
      output_tokens: "777",
      reasoning_tokens: "555",
      cache_write_tokens: "100",
    };
    const fastPlain = tryEvaluateFastLinearAtoms(plainSnap, plainUsage);
    expect(fastPlain).not.toBeNull();
    expect(fastPlain).toBe(evaluateSnapshotCost(plainSnap, plainUsage).total_atoms);

    let seed = 0x12345678;
    const nextInt = (max: number): number => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return seed % (max + 1);
    };
    for (let i = 0; i < 200; i++) {
      const inp = nextInt(50_000);
      const out = nextInt(20_000);
      const reas = nextInt(out);
      const cached = nextInt(50_000);
      const w5 = nextInt(10_000);
      const w1h = nextInt(10_000);
      const mode = i % 4;

      const splitUsage: Usage =
        mode === 0
          ? {
              input_tokens: String(inp),
              output_tokens: String(out),
              reasoning_tokens: String(reas),
              cached_input_tokens: String(cached),
              cache_write_tokens: String(w5 + w1h),
              cache_write_5m_tokens: String(w5),
              cache_write_1h_tokens: String(w1h),
            }
          : mode === 1
            ? {
                input_tokens: String(inp),
                output_tokens: String(out),
                reasoning_tokens: String(reas),
                cache_write_5m_tokens: String(w5),
                cache_write_1h_tokens: String(w1h),
              }
            : mode === 2
              ? {
                  input_tokens: String(inp),
                  output_tokens: String(out),
                  reasoning_tokens: String(reas),
                  cache_write_tokens: String(w5),
                }
              : {
                  input_tokens: String(inp),
                  output_tokens: String(out),
                  reasoning_tokens: String(reas),
                  cached_input_tokens: String(cached),
                };
      const fSplit = tryEvaluateFastLinearAtoms(splitSnap, splitUsage);
      expect(fSplit).not.toBeNull();
      expect(fSplit).toBe(evaluateSnapshotCost(splitSnap, splitUsage).total_atoms);

      const aggUsage: Usage =
        mode === 0
          ? {
              input_tokens: String(inp),
              output_tokens: String(out),
              reasoning_tokens: String(reas),
              cache_write_tokens: String(w5 + w1h),
              cache_write_5m_tokens: String(w5),
              cache_write_1h_tokens: String(w1h),
            }
          : mode === 1
            ? {
                input_tokens: String(inp),
                output_tokens: String(out),
                reasoning_tokens: String(reas),
                cache_write_5m_tokens: String(w5),
              }
            : mode === 2
              ? {
                  input_tokens: String(inp),
                  output_tokens: String(out),
                  reasoning_tokens: String(reas),
                  cache_write_1h_tokens: String(w1h),
                }
              : {
                  input_tokens: String(inp),
                  output_tokens: String(out),
                  reasoning_tokens: String(reas),
                  cache_write_tokens: String(w5),
                };
      const fAgg = tryEvaluateFastLinearAtoms(aggSnap, aggUsage);
      expect(fAgg).not.toBeNull();
      expect(fAgg).toBe(evaluateSnapshotCost(aggSnap, aggUsage).total_atoms);
    }

    expect(planUsesCharacterPricing(plan, "plain-linear")).toBe(false);
    expect(planUsesCharacterPricing(plan, "char-tts")).toBe(true);
  });

  test("bails out cleanly on invalid reasoning_tokens > output_tokens and mismatched/incomplete cache writes", () => {
    const invalidCases: { snap: typeof splitSnap; usage: Usage }[] = [
      {
        snap: splitSnap,
        usage: { input_tokens: "10", output_tokens: "100", reasoning_tokens: "101" },
      },
      {
        snap: splitSnap,
        usage: {
          input_tokens: "10",
          output_tokens: "10",
          cache_write_tokens: "500",
          cache_write_5m_tokens: "300",
          cache_write_1h_tokens: "100",
        },
      },
      {
        snap: splitSnap,
        usage: {
          input_tokens: "10",
          output_tokens: "10",
          cache_write_5m_tokens: "300",
        },
      },
      {
        snap: aggSnap,
        usage: {
          input_tokens: "10",
          output_tokens: "10",
          cache_write_tokens: "200",
          cache_write_5m_tokens: "300",
        },
      },
    ];
    for (const { snap, usage } of invalidCases) {
      expect(tryEvaluateFastLinearAtoms(snap, usage)).toBeNull();
      expect(() => evaluateSnapshotAtoms(snap, usage)).toThrow();
    }
  });
});
