import { describe, expect, test } from "bun:test";
import {
  compileRatingPlan,
  DEFAULT_CURRENCY_DECIMALS,
  DomainError,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  quoteCompiledSnapshotReservation,
  type RateCard,
} from "@gateway/kernel";
import {
  backfillCardCeilings,
  buildPricingSnapshotSummary,
  clampOutputForSnapshots,
  evaluateSnapshotAtoms,
  evaluateSnapshotCost,
  evaluateSupplierCost,
  formatFxNumericSnapshot,
  getPriceDigest,
  quoteMaxReservationAtoms,
  quoteReservationAtoms,
  resolveCustomerPricingSnapshot,
  resolveSupplierPricingSnapshot,
  type ModelPricingMeta,
} from "../pricing.ts";
import { formatErrorResponse } from "../proxy.ts";

const RATED_AT = "2026-06-01T12:00:00.000Z";
const RATED_AT_MS = Date.parse(RATED_AT);

function makePlan() {
  const claudeSupplier: RateCard = backfillCardCeilings({
    id: "rc-claude-sup",
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "claude-sonnet",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("3.00", "USD"),
      output_tokens: perMillionRateToAtomRational("15.00", "USD"),
      cached_input_tokens: perMillionRateToAtomRational("0.30", "USD"),
      cache_write_5m_tokens: perMillionRateToAtomRational("3.75", "USD"),
      cache_write_1h_tokens: perMillionRateToAtomRational("6.00", "USD"),
    },
    reasoning_rate: perMillionRateToAtomRational("20.00", "USD"),
    ceilings: {},
  });
  const claudeCustomer: RateCard = backfillCardCeilings({
    id: "rc-claude-cust",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "claude-sonnet",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("4.00", "USD"),
      output_tokens: perMillionRateToAtomRational("20.00", "USD"),
      cached_input_tokens: perMillionRateToAtomRational("0.40", "USD"),
      cache_write_5m_tokens: perMillionRateToAtomRational("5.00", "USD"),
      cache_write_1h_tokens: perMillionRateToAtomRational("8.00", "USD"),
    },
    reasoning_rate: perMillionRateToAtomRational("25.00", "USD"),
    ceilings: {},
  });
  const ptsSupplier: RateCard = backfillCardCeilings({
    id: "rc-pts-sup",
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "gpt-mini",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("1.00", "USD"),
      output_tokens: perMillionRateToAtomRational("2.00", "USD"),
    },
    ceilings: {},
  });
  const ptsCustomerUsd: RateCard = backfillCardCeilings({
    id: "rc-pts-cust-usd",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "gpt-mini",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("2.00", "USD"),
      output_tokens: perMillionRateToAtomRational("4.00", "USD"),
    },
    ceilings: {},
  });
  const ptsCustomerExplicit: RateCard = backfillCardCeilings({
    id: "rc-pts-cust-pts",
    side: "CUSTOMER",
    currency: "POINTS",
    basis: "PROVIDER_USAGE",
    model: "gpt-mini",
    operation: "*",
    rates: {
      input_tokens: perMillionRateToAtomRational("1500", "POINTS"),
      output_tokens: perMillionRateToAtomRational("3000", "POINTS"),
    },
    ceilings: {},
  });
  const imgSupplier: RateCard = backfillCardCeilings({
    id: "rc-img-sup",
    side: "SUPPLIER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "gpt-image-1",
    operation: "images",
    rates: { images: perUnitRateToAtomRational("0.04", "USD") },
    ceilings: { images: "10" },
  });
  const imgCustomer: RateCard = backfillCardCeilings({
    id: "rc-img-cust",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    model: "gpt-image-1",
    operation: "images",
    rates: { images: perUnitRateToAtomRational("0.06", "USD") },
    ceilings: { images: "10" },
  });

  return compileRatingPlan({
    rateCards: [
      claudeSupplier,
      claudeCustomer,
      ptsSupplier,
      ptsCustomerUsd,
      ptsCustomerExplicit,
      imgSupplier,
      imgCustomer,
    ],
    fxRates: [
      {
        id: "fx-usd-pts",
        base_currency: "USD",
        quote_currency: "POINTS",
        rate: { numerator: "1000", denominator: "1" },
        effective_from: "2026-01-01T00:00:00Z",
      },
      {
        id: "fx-cny-usd",
        base_currency: "CNY",
        quote_currency: "USD",
        rate: { numerator: "100", denominator: "725" },
        effective_from: "2026-01-01T00:00:00Z",
      },
    ],
    currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
  });
}

describe("Gateway CompiledRatingPlan pricing, FX, and budget clamping", () => {
  test("computes exact USD (9 decimals) costs including split 5m/1h cache writes and reasoning", () => {
    const plan = makePlan();
    const snap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "claude-sonnet",
      operation: "messages",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const breakdown = evaluateSnapshotCost(snap, {
      input_tokens: "1000",
      cached_input_tokens: "2000",
      cache_write_5m_tokens: "1000",
      cache_write_1h_tokens: "1000",
      output_tokens: "1500",
      reasoning_tokens: "500",
    });
    const expected = 4_000_000n + 800_000n + 5_000_000n + 8_000_000n + 20_000_000n + 12_500_000n;
    expect(breakdown.total_atoms).toBe(expected);
  });

  test("converts USD pricing to POINTS via active FX or prefers native POINTS rate card", () => {
    const plan = makePlan();
    const fxPts = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "claude-sonnet",
      operation: "chat",
      currency: "POINTS",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    expect(fxPts.snapshot.fx_version_id).toBe("fx-usd-pts");
    expect(
      evaluateSnapshotCost(fxPts, { input_tokens: "1000", output_tokens: "1000" }).total_atoms,
    ).toBe(4_000_000n + 20_000_000n);

    const nativePts = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "gpt-mini",
      operation: "chat",
      currency: "POINTS",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    expect(nativePts.snapshot.fx_version_id).toBeNull();
    expect(
      evaluateSnapshotCost(nativePts, { input_tokens: "1000", output_tokens: "1000" }).total_atoms,
    ).toBe(1_500_000n + 3_000_000n);
  });

  test("scales supplier cost by cost_multiplier_bps, formats compact pricing_snapshot & numeric FX, and caches WeakMap priceDigest", () => {
    const plan = makePlan();
    const sup = resolveSupplierPricingSnapshot({
      plan,
      modelPublicId: "claude-sonnet",
      operation: "chat",
      ratedAtIso: RATED_AT,
    })!;
    const baseEval = evaluateSupplierCost({
      plan,
      supplierSnapshot: sup,
      usage: { input_tokens: "1000", output_tokens: "1000" },
      costMultiplierBps: 10_000,
      ratedAtMs: RATED_AT_MS,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const discEval = evaluateSupplierCost({
      plan,
      supplierSnapshot: sup,
      usage: { input_tokens: "1000", output_tokens: "1000" },
      costMultiplierBps: 7_500,
      ratedAtMs: RATED_AT_MS,
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    expect(baseEval.supplierCostUsdAtoms).toBe(18_000_000n);
    expect(discEval.supplierCostUsdAtoms).toBe(13_500_000n);

    const cust = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "claude-sonnet",
      operation: "chat",
      currency: "POINTS",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const summary = buildPricingSnapshotSummary(cust, sup, null);
    expect(summary).toEqual({
      rc: "rc-claude-cust",
      sc: "rc-claude-sup",
      fx: "fx-usd-pts",
    });
    expect(formatFxNumericSnapshot({ numerator: "100", denominator: "725" })).toBe("0.137931");
    expect(formatFxNumericSnapshot({ numerator: "1000", denominator: "1" })).toBe("1000");

    const metaA: ModelPricingMeta = {
      modelId: "m1",
      rateCardIds: ["rc-claude-cust"],
      sourceDigests: ["a".repeat(64)],
    };
    const metaB: ModelPricingMeta = {
      modelId: "m2",
      rateCardIds: ["rc-pts-cust-usd"],
      sourceDigests: ["b".repeat(64)],
    };
    expect(getPriceDigest(metaA)).toBe(getPriceDigest(metaA));
    expect(getPriceDigest(metaA)).not.toBe(getPriceDigest(metaB));
    expect(getPriceDigest(metaA)).toHaveLength(64);
  });

  test("H6 & C3: worst-case reservation covers 1h cache writes, reasoning, and multi-candidate clamping", () => {
    const plan = makePlan();
    const claude = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "claude-sonnet",
      operation: "messages",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const mini = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "gpt-mini",
      operation: "messages",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    expect(quoteReservationAtoms(claude, { estimatedInputTokens: 1_000 }, 1_000)).toBe(
      8_000_000n + 25_000_000n,
    );
    expect(quoteReservationAtoms(mini, { estimatedInputTokens: 1_000 }, 1_000)).toBe(6_000_000n);
    expect(quoteMaxReservationAtoms([mini, claude], { estimatedInputTokens: 1_000 }, 1_000)).toBe(
      33_000_000n,
    );

    const clamped = clampOutputForSnapshots({
      snapshots: [mini, claude],
      measurement: { estimatedInputTokens: 1_000 },
      requestedOutputBound: 1_000,
      availableBudgetAtoms: 13_000_000n,
      minClampedOutputTokens: 16,
    });
    expect(clamped.affordable).toBe(true);
    expect(clamped.clamped).toBe(true);
    expect(clamped.outputBound).toBe(200);
    expect(clamped.maxEstAtoms).toBeLessThanOrEqual(13_000_000n);
  });

  test("clampOutputForSnapshots fits tight budget and rejects unaffordable or below-required requests", () => {
    const plan = makePlan();
    const mini = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "gpt-mini",
      operation: "chat",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const ample = clampOutputForSnapshots({
      snapshots: [mini],
      measurement: { estimatedInputTokens: 1_000 },
      requestedOutputBound: 1_000,
      availableBudgetAtoms: 100_000_000n,
      minClampedOutputTokens: 64,
    });
    expect(ample).toEqual({
      clamped: false,
      affordable: true,
      outputBound: 1_000,
      maxEstAtoms: 6_000_000n,
    });

    const tight = clampOutputForSnapshots({
      snapshots: [mini],
      measurement: { estimatedInputTokens: 1_000 },
      requestedOutputBound: 4_000,
      availableBudgetAtoms: 3_000_000n,
      minClampedOutputTokens: 64,
    });
    expect(tight.affordable).toBe(true);
    expect(tight.clamped).toBe(true);
    expect(tight.outputBound).toBe(250);
    expect(tight.maxEstAtoms).toBeLessThanOrEqual(3_000_000n);

    expect(
      clampOutputForSnapshots({
        snapshots: [mini],
        measurement: { estimatedInputTokens: 1_000 },
        requestedOutputBound: 4_000,
        availableBudgetAtoms: 2_100_000n,
        minClampedOutputTokens: 64,
      }).affordable,
    ).toBe(false);

    expect(
      clampOutputForSnapshots({
        snapshots: [mini],
        measurement: { estimatedInputTokens: 1_000 },
        requestedOutputBound: 4_000,
        availableBudgetAtoms: 3_000_000n,
        minClampedOutputTokens: 64,
        requiredOutputTokens: 500,
      }).affordable,
    ).toBe(false);
  });

  test("prices per-image media_units accurately in USD and POINTS and reserves exact image count", () => {
    const plan = makePlan();
    const imgUsd = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "gpt-image-1",
      operation: "images",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const imgPts = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "gpt-image-1",
      operation: "images",
      currency: "POINTS",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;
    const imgSup = resolveSupplierPricingSnapshot({
      plan,
      modelPublicId: "gpt-image-1",
      operation: "images",
      ratedAtIso: RATED_AT,
    })!;
    expect(evaluateSnapshotCost(imgUsd, { images: "3" }).total_atoms).toBe(180_000_000n);
    expect(evaluateSnapshotCost(imgPts, { images: "3" }).total_atoms).toBe(180_000_000n);
    expect(evaluateSnapshotCost(imgSup, { images: "3" }).total_atoms).toBe(120_000_000n);
    expect(quoteReservationAtoms(imgUsd, { images: 2 }, 0)).toBe(120_000_000n);
  });

  test("PlanResolutionCache reuses compiled snapshots while respecting time windows, effective transitions, and org targets", () => {
    const timedPlan = compileRatingPlan({
      rateCards: [
        {
          id: "rc-timed-cust",
          side: "CUSTOMER",
          model: "deepseek-flash",
          operation: "chat",
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: {
            input_tokens: { numerator: "2000", denominator: "1" },
            output_tokens: { numerator: "8000", denominator: "1" },
          },
          ceilings: { input_tokens: "128000", output_tokens: "16384" },
        },
      ],
      modifiers: [
        {
          id: "mod-offpeak",
          layer: "PRODUCT",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 10,
          enabled: true,
          match: { side: "CUSTOMER", model: "deepseek-flash" },
          multiplier: { numerator: "1", denominator: "2" },
          time_windows: [{ timezone: "Asia/Shanghai", start_minute: 30, end_minute: 510 }],
        },
        {
          id: "mod-vip",
          layer: "COMMERCIAL",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 20,
          enabled: true,
          match: { side: "CUSTOMER", model: "deepseek-flash", billing_account_id: "org-vip" },
          multiplier: { numerator: "9", denominator: "10" },
          effective_from: "2026-06-15T01:00:00Z",
        },
      ],
    });

    const beforeWindow = resolveCustomerPricingSnapshot({
      plan: timedPlan,
      modelPublicId: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      ratedAtIso: "2026-06-15T00:29:59+08:00",
      organizationId: "org-regular-a",
    })!;
    const sameMinuteDifferentOrg = resolveCustomerPricingSnapshot({
      plan: timedPlan,
      modelPublicId: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      ratedAtIso: "2026-06-15T00:29:10+08:00",
      organizationId: "org-regular-b",
    })!;
    const insideWindow = resolveCustomerPricingSnapshot({
      plan: timedPlan,
      modelPublicId: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      ratedAtIso: "2026-06-15T00:30:00+08:00",
      organizationId: "org-regular-a",
    })!;
    const vipBefore = resolveCustomerPricingSnapshot({
      plan: timedPlan,
      modelPublicId: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      ratedAtIso: "2026-06-15T00:59:59.999Z",
      organizationId: "org-vip",
    })!;
    const vipAtBoundary = resolveCustomerPricingSnapshot({
      plan: timedPlan,
      modelPublicId: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      ratedAtIso: "2026-06-15T01:00:00.000Z",
      organizationId: "org-vip",
    })!;

    expect(sameMinuteDifferentOrg).toBe(beforeWindow);
    expect(
      evaluateSnapshotCost(beforeWindow, { input_tokens: "1000", output_tokens: "0" }).total_atoms,
    ).toBe(2_000_000n);
    expect(
      evaluateSnapshotCost(insideWindow, { input_tokens: "1000", output_tokens: "0" }).total_atoms,
    ).toBe(1_000_000n);
    expect(
      evaluateSnapshotCost(vipBefore, { input_tokens: "1000", output_tokens: "0" }).total_atoms,
    ).toBe(2_000_000n);
    expect(
      evaluateSnapshotCost(vipAtBoundary, { input_tokens: "1000", output_tokens: "0" }).total_atoms,
    ).toBe(1_800_000n);
    expect(formatFxNumericSnapshot(null)).toBeNull();
  });

  test("FastLinearPlan matches full rational evaluator & reserver bit-for-bit across fractional FX, modifiers, and charge bounds", () => {
    const plan = compileRatingPlan({
      rateCards: [
        {
          id: "rc-frac-cust",
          side: "CUSTOMER",
          model: "frac-model",
          operation: "chat",
          currency: "CNY",
          basis: "PROVIDER_USAGE",
          rates: {
            input_tokens: { numerator: "2000", denominator: "3" },
            output_tokens: { numerator: "8000", denominator: "7" },
            cached_input_tokens: { numerator: "500", denominator: "3" },
          },
          ceilings: {
            input_tokens: "128000",
            output_tokens: "16384",
            cached_input_tokens: "128000",
          },
          min_charge_atoms: "10000",
          max_charge_atoms: "500000000",
        },
      ],
      modifiers: [
        {
          id: "mod-frac-disc",
          layer: "PRODUCT",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 10,
          enabled: true,
          match: { side: "CUSTOMER", model: "frac-model" },
          multiplier: { numerator: "17", denominator: "20" },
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
    });

    const snap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "frac-model",
      operation: "chat",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;

    const cases = [
      { input_tokens: "0", output_tokens: "0" },
      { input_tokens: "1", output_tokens: "1" },
      { input_tokens: "20", output_tokens: "50" },
      { input_tokens: "137", output_tokens: "991", cached_input_tokens: "4321" },
      { input_tokens: "128000", output_tokens: "16384", cached_input_tokens: "0" },
    ];
    for (const usage of cases) {
      expect(evaluateSnapshotAtoms(snap, usage)).toBe(
        evaluateSnapshotCost(snap, usage).total_atoms,
      );
    }

    for (const [estIn, outBound] of [
      [1, 0],
      [20, 128],
      [1024, 4096],
      [128000, 16384],
    ] as const) {
      const fastRes = quoteReservationAtoms(snap, { estimatedInputTokens: estIn }, outBound);
      const exactRes = BigInt(
        quoteCompiledSnapshotReservation(
          snap,
          { estimatedInputTokens: estIn },
          outBound === 0 ? "zero" : outBound,
        ).amount_atoms,
      );
      expect(fastRes).toBe(exactRes);
    }
  });

  test("regression: raising model max_output_tokens/context_window above stale price_versions ceilings succeeds instead of throwing billing_ceiling", () => {
    const staleCard: RateCard = {
      id: "rc-deepseek-stale",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "deepseek-flash",
      operation: "*",
      rates: {
        input_tokens: perMillionRateToAtomRational("0.30", "USD"),
        output_tokens: perMillionRateToAtomRational("1.20", "USD"),
        cached_input_tokens: perMillionRateToAtomRational("0.006", "USD"),
      },
      ceilings: {
        input_tokens: "128000",
        output_tokens: "8192",
        cached_input_tokens: "128000",
      },
    };
    const hydrated = backfillCardCeilings(staleCard, {
      contextWindow: 500_000,
      maxOutputTokens: 65_536,
    });
    expect(hydrated.ceilings.output_tokens).toBe("65536");
    expect(hydrated.ceilings.input_tokens).toBe("500000");
    expect(hydrated.ceilings.cached_input_tokens).toBe("500000");

    const plan = compileRatingPlan({
      rateCards: [hydrated],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = resolveCustomerPricingSnapshot({
      plan,
      modelPublicId: "deepseek-flash",
      operation: "responses",
      currency: "USD",
      ratedAtIso: RATED_AT,
      organizationId: "org-1",
    })!;

    const atoms = quoteReservationAtoms(snap, { estimatedInputTokens: 350_000 }, 65_536);
    expect(atoms).toBe(350_000n * 300n + 65_536n * 1200n);

    const higherExplicit = backfillCardCeilings(
      {
        ...staleCard,
        ceilings: {
          input_tokens: "1000000",
          output_tokens: "131072",
          cached_input_tokens: "1000000",
        },
      },
      { contextWindow: 500_000, maxOutputTokens: 65_536 },
    );
    expect(higherExplicit.ceilings.input_tokens).toBe("1000000");
    expect(higherExplicit.ceilings.output_tokens).toBe("131072");
  });

  test("regression: formatErrorResponse maps DomainError ceiling violations to 400 instead of 500", async () => {
    const res = formatErrorResponse(
      "responses",
      new DomainError("billing_ceiling", "Output bound exceeds reservation ceiling"),
      "req-ceiling-1",
    );
    expect(res.status).toBe(400);
    const body = (await res.json()) as { error: { code: string; message: string } };
    expect(body.error.code).toBe("billing_ceiling");
    expect(body.error.message).toBe("Output bound exceeds reservation ceiling");

    const inputRes = formatErrorResponse(
      "chat",
      new DomainError("input_reservation_ceiling", "Visible input estimate exceeds ceiling"),
      "req-ceiling-2",
    );
    expect(inputRes.status).toBe(400);
  });
});
