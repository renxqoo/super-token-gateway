import { describe, expect, test } from "bun:test";
import {
  BUILTIN_CURRENCIES,
  DEFAULT_CURRENCY_DECIMALS,
  compileRatingPlan,
  convertAtomsWithFx,
  currencyDecimals,
  evaluateMargin,
  evaluateSnapshotAtoms,
  evaluateSnapshotBreakdown,
  formatAtomsToDecimal,
  isCurrencyCode,
  parseDecimalToAtoms,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  resolvePricingSnapshot,
  scaleRationalByDecimalsDiff,
  type FxRateVersion,
  type PriceModifier,
  type RateCard,
} from "../index.ts";

const R = (numerator: string, denominator = "1") => ({ numerator, denominator });

const FX_RATES: readonly FxRateVersion[] = [
  {
    id: "fx-usd-cny",
    base_currency: "USD",
    quote_currency: "CNY",
    rate: R("725", "100"),
    effective_from: "2026-01-01T00:00:00Z",
  },
  {
    id: "fx-cny-usd",
    base_currency: "CNY",
    quote_currency: "USD",
    rate: R("100", "725"),
    effective_from: "2026-01-01T00:00:00Z",
  },
  {
    id: "fx-usd-points",
    base_currency: "USD",
    quote_currency: "POINTS",
    rate: R("1000", "1"),
    effective_from: "2026-01-01T00:00:00Z",
  },
  {
    id: "fx-cny-points",
    base_currency: "CNY",
    quote_currency: "POINTS",
    rate: R("4000", "29"),
    effective_from: "2026-01-01T00:00:00Z",
  },
  {
    id: "fx-cny-eur",
    base_currency: "CNY",
    quote_currency: "EUR",
    rate: R("128", "1000"),
    effective_from: "2026-01-01T00:00:00Z",
  },
];

const DEEPSEEK_CNY_CARD: RateCard = {
  id: "deepseek-cny-std",
  side: "CUSTOMER",
  currency: "CNY",
  basis: "PROVIDER_USAGE",
  model: "deepseek-flash",
  operation: "*",
  rates: {
    input_tokens: perMillionRateToAtomRational("2", "CNY"),
    cached_input_tokens: perMillionRateToAtomRational("0.04", "CNY"),
    output_tokens: perMillionRateToAtomRational("8", "CNY"),
  },
  ceilings: {
    input_tokens: "1000000",
    cached_input_tokens: "1000000",
    output_tokens: "64000",
  },
};

describe("V1: dynamic multi-currency decimals and hetero-decimal FX atom scaling", () => {
  test("built-in and custom currencies resolve decimals and format/parse cleanly", () => {
    expect(BUILTIN_CURRENCIES).toEqual(["USD", "CNY", "POINTS"]);
    expect(DEFAULT_CURRENCY_DECIMALS).toEqual({ USD: 9, CNY: 9, POINTS: 6 });
    expect(isCurrencyCode("CNY")).toBe(true);
    expect(isCurrencyCode("EUR")).toBe(true);
    expect(isCurrencyCode("CREDITS")).toBe(true);
    expect(isCurrencyCode("eur")).toBe(false);
    expect(isCurrencyCode("US")).toBe(false);
    expect(isCurrencyCode("ABCDEFGHI")).toBe(false);
    expect(isCurrencyCode("US1")).toBe(false);

    const decimalsMap = { EUR: 9, JPY: 4 };
    expect(currencyDecimals("EUR", decimalsMap)).toBe(9);
    expect(currencyDecimals("JPY", decimalsMap)).toBe(4);
    expect(parseDecimalToAtoms("12.345", { currency: "EUR", decimalsMap })).toBe("12345000000");
    expect(formatAtomsToDecimal(39_940_096n, { currency: "EUR", decimalsMap })).toBe("0.039940096");
    expect(() => currencyDecimals("JPY", { JPY: 19 })).toThrow(RangeError);
    expect(() => currencyDecimals("JPY", { JPY: -1 })).toThrow(RangeError);
    expect(() => currencyDecimals("GBP")).toThrow(TypeError);
  });

  test("V1-1 and V1-2: exact fiat-to-wallet conversion across USD and hetero-decimal POINTS", () => {
    expect(scaleRationalByDecimalsDiff({ numerator: 4000n, denominator: 29n }, 9, 6)).toEqual({
      numerator: 4n,
      denominator: 29n,
    });

    expect(
      convertAtomsWithFx({
        atoms: 7_250n,
        rateNumerator: 100n,
        rateDenominator: 725n,
        baseDecimals: 2,
        quoteDecimals: 9,
        rounding: "floor",
      }),
    ).toBe(10_000_000_000n);

    expect(
      convertAtomsWithFx({
        atoms: 72_500_000_000n,
        rateNumerator: 100n,
        rateDenominator: 725n,
        baseDecimals: 9,
        quoteDecimals: 9,
        rounding: "ceil",
      }),
    ).toBe(10_000_000_000n);

    expect(
      convertAtomsWithFx({
        atoms: 725n,
        rateNumerator: 4000n,
        rateDenominator: 29n,
        baseDecimals: 2,
        quoteDecimals: 6,
        rounding: "floor",
      }),
    ).toBe(1_000_000_000n);

    expect(
      convertAtomsWithFx({
        atoms: 7_250_000_000n,
        rateNumerator: 4000n,
        rateDenominator: 29n,
        baseDecimals: 9,
        quoteDecimals: 6,
        rounding: "ceil",
      }),
    ).toBe(1_000_000_000n);
  });

  test("V1-3..V1-6: CNY rate card settles identically across CNY, USD, POINTS (hetero-decimal), and custom EUR", () => {
    const plan = compileRatingPlan({
      rateCards: [DEEPSEEK_CNY_CARD],
      fxRates: FX_RATES,
      currencyDecimals: { EUR: 9 },
      requireCeilings: true,
    });
    const usage = {
      input_tokens: "123456",
      cached_input_tokens: "50000",
      output_tokens: "7890",
    };

    const cnySnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(cnySnap.fx_version_id).toBeNull();
    expect(cnySnap.atom_fx_rate).toBeNull();
    expect(evaluateSnapshotAtoms(cnySnap, usage)).toBe(312_032_000n);

    const usdSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(usdSnap.fx_version_id).toBe("fx-cny-usd");
    expect(usdSnap.fx_rate).toEqual(R("100", "725"));
    expect(usdSnap.atom_fx_rate).toEqual(R("4", "29"));
    expect(evaluateSnapshotAtoms(usdSnap, usage)).toBe(43_038_897n);

    const pointsSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "POINTS",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(pointsSnap.fx_version_id).toBe("fx-cny-points");
    expect(pointsSnap.fx_rate).toEqual(R("4000", "29"));
    expect(pointsSnap.atom_fx_rate).toEqual(R("4", "29"));
    expect(evaluateSnapshotAtoms(pointsSnap, usage)).toBe(43_038_897n);

    const eurSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "EUR",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(eurSnap.fx_version_id).toBe("fx-cny-eur");
    expect(eurSnap.atom_fx_rate).toEqual(R("16", "125"));
    expect(evaluateSnapshotAtoms(eurSnap, usage)).toBe(39_940_096n);
  });

  test("hetero-decimal FX also scales min_charge_atoms and max_charge_atoms via atom_fx_rate", () => {
    const boundedCard: RateCard = {
      id: "bounded-usd",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "bounded",
      operation: "chat",
      rates: { input_tokens: perMillionRateToAtomRational("1", "USD") },
      ceilings: { input_tokens: "1000000" },
      min_charge_atoms: "1000000000",
      max_charge_atoms: "5000000000",
    };
    expect(() => compileRatingPlan({ rateCards: [boundedCard], fxRates: FX_RATES })).toThrow(
      TypeError,
    );
    const plan = compileRatingPlan({
      rateCards: [boundedCard],
      fxRates: FX_RATES,
      currencyDecimals: { EUR: 9 },
    });
    const pointsSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "bounded",
      operation: "chat",
      currency: "POINTS",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(pointsSnap.atom_fx_rate).toEqual(R("1", "1"));
    const low = evaluateSnapshotBreakdown(pointsSnap, { input_tokens: "10" });
    expect(low.clamped_by).toBe("MIN_CHARGE");
    expect(low.total_atoms).toBe(1_000_000_000n);
    const high = evaluateSnapshotBreakdown(pointsSnap, { input_tokens: "10000000" });
    expect(high.clamped_by).toBe("MAX_CHARGE");
    expect(high.total_atoms).toBe(5_000_000_000n);
  });
});

describe("V2: 26-dimension multimodal pricing, matrix, quantizers, cliff, bounds, and margin", () => {
  test("V2-1: text + 5m/1h cache writes + separate reasoning token split", () => {
    const card: RateCard = {
      id: "v2-1-text",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "claude-thinking",
      operation: "messages",
      rates: {
        input_tokens: perMillionRateToAtomRational("3", "USD"),
        cached_input_tokens: perMillionRateToAtomRational("0.3", "USD"),
        cache_write_5m_tokens: perMillionRateToAtomRational("3.75", "USD"),
        cache_write_1h_tokens: perMillionRateToAtomRational("6", "USD"),
        output_tokens: perMillionRateToAtomRational("15", "USD"),
      },
      reasoning_rate: perMillionRateToAtomRational("20", "USD"),
      ceilings: {
        input_tokens: "200000",
        cached_input_tokens: "200000",
        cache_write_5m_tokens: "200000",
        cache_write_1h_tokens: "200000",
        output_tokens: "32000",
      },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "claude-thinking",
      operation: "messages",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(
      evaluateSnapshotAtoms(snap, {
        input_tokens: "10000",
        cached_input_tokens: "40000",
        cache_write_5m_tokens: "2000",
        cache_write_1h_tokens: "1000",
        output_tokens: "5000",
        reasoning_tokens: "2000",
      }),
    ).toBe(140_500_000n);
  });

  test("V2-2: image attribute matrix matches size and quality", () => {
    const card: RateCard = {
      id: "v2-2-images",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-image-1",
      operation: "images",
      rates: {},
      matrix: [
        {
          match: { size: "1024x1024", quality: "low" },
          rates: { images: perUnitRateToAtomRational("0.011", "USD") },
        },
        {
          match: { size: "1024x1024", quality: "high" },
          rates: { images: perUnitRateToAtomRational("0.167", "USD") },
        },
        {
          match: { size: "1024x1536", quality: "high" },
          rates: { images: perUnitRateToAtomRational("0.25", "USD") },
        },
      ],
      ceilings: { images: "10" },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snapA = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "gpt-image-1",
      operation: "images",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
      attrs: { size: "1024x1024", quality: "high" },
    });
    expect(evaluateSnapshotAtoms(snapA, { images: "2" })).toBe(334_000_000n);

    const snapB = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "gpt-image-1",
      operation: "images",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
      attrs: { size: "1024x1536", quality: "high" },
    });
    expect(evaluateSnapshotAtoms(snapB, { images: "1" })).toBe(250_000_000n);
  });

  test("V2-3: video attribute matrix with min_units and step quantizer in CNY", () => {
    const card: RateCard = {
      id: "v2-3-videos",
      side: "CUSTOMER",
      currency: "CNY",
      basis: "PROVIDER_USAGE",
      model: "sora-2",
      operation: "videos",
      rates: {},
      matrix: [
        {
          match: { resolution: "1080p", has_audio: true },
          rates: { video_seconds: perUnitRateToAtomRational("1.5", "CNY") },
          quantizers: { video_seconds: { min_units: "5", step: "1" } },
        },
      ],
      ceilings: { video_seconds: "60" },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "sora-2",
      operation: "videos",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00Z",
      attrs: { resolution: "1080p", has_audio: true },
    });
    expect(evaluateSnapshotAtoms(snap, { video_seconds: "3" })).toBe(7_500_000_000n);
    expect(evaluateSnapshotAtoms(snap, { video_seconds: "5.2" })).toBe(9_000_000_000n);
    expect(evaluateSnapshotAtoms(snap, { video_seconds: "10" })).toBe(15_000_000_000n);
  });

  test("V2-4: speech INPUT_CHARACTERS pricing in CNY", () => {
    const card: RateCard = {
      id: "v2-4-speech",
      side: "CUSTOMER",
      currency: "CNY",
      basis: "INPUT_CHARACTERS",
      model: "tts-1",
      operation: "speech",
      rates: {
        characters: perMillionRateToAtomRational("15", "CNY"),
      },
      ceilings: { characters: "100000" },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "tts-1",
      operation: "speech",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00Z",
    });
    expect(evaluateSnapshotAtoms(snap, {}, "1250")).toBe(18_750_000n);
  });

  test("V2-5: long-context cliff switches cleanly at 200,000 vs 200,001 tokens", () => {
    const card: RateCard = {
      id: "v2-5-cliff",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "claude-long",
      operation: "chat",
      rates: {
        input_tokens: perMillionRateToAtomRational("3", "USD"),
        output_tokens: perMillionRateToAtomRational("15", "USD"),
      },
      cliff: {
        driver: ["input_tokens", "cached_input_tokens"],
        tiers: [
          { min_driver: "0", rates: {} },
          {
            min_driver: "200001",
            rates: {
              input_tokens: perMillionRateToAtomRational("6", "USD"),
              output_tokens: perMillionRateToAtomRational("22.5", "USD"),
            },
          },
        ],
      },
      ceilings: {
        input_tokens: "1000000",
        cached_input_tokens: "1000000",
        output_tokens: "64000",
      },
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "claude-long",
      operation: "chat",
      currency: "USD",
      rated_at: "2026-06-15T12:00:00Z",
    });

    const tier0 = evaluateSnapshotBreakdown(snap, {
      input_tokens: "200000",
      output_tokens: "1000",
    });
    expect(tier0.matched_cliff_tier_index).toBe(0);
    expect(tier0.total_atoms).toBe(615_000_000n);

    const tier1 = evaluateSnapshotBreakdown(snap, {
      input_tokens: "200001",
      output_tokens: "1000",
    });
    expect(tier1.matched_cliff_tier_index).toBe(1);
    expect(tier1.total_atoms).toBe(1_222_506_000n);
  });

  test("V2-6: per-request min_charge_atoms and max_charge_atoms clamping", () => {
    const card: RateCard = {
      id: "v2-6-bounds",
      side: "CUSTOMER",
      currency: "CNY",
      basis: "PROVIDER_USAGE",
      model: "bounded-cny",
      operation: "chat",
      rates: { input_tokens: perMillionRateToAtomRational("2", "CNY") },
      ceilings: { input_tokens: "1000000" },
      min_charge_atoms: "5000000",
      max_charge_atoms: "500000000",
    };
    const plan = compileRatingPlan({ rateCards: [card], requireCeilings: true });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "bounded-cny",
      operation: "chat",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00Z",
    });

    const minHit = evaluateSnapshotBreakdown(snap, { input_tokens: "100" });
    expect(minHit.clamped_by).toBe("MIN_CHARGE");
    expect(minHit.total_atoms).toBe(5_000_000n);

    const maxHit = evaluateSnapshotBreakdown(snap, { input_tokens: "300000" });
    expect(maxHit.clamped_by).toBe("MAX_CHARGE");
    expect(maxHit.total_atoms).toBe(500_000_000n);
  });

  test("V2-7: cross-currency margin evaluation detects normal and negative margins accurately", () => {
    const normal = evaluateMargin({
      customerCurrency: "USD",
      customerAtoms: 100_000_000n,
      supplierCurrency: "CNY",
      supplierAtoms: 402_000_000n,
      supplierToCustomerFx: R("100", "725"),
      policy: { allow_negative_margin: false },
    });
    expect(normal.comparable).toBe(true);
    expect(normal.normalized_supplier_atoms).toBe(55_448_276n);
    expect(normal.gross_margin_atoms).toBe(44_551_724n);
    expect(normal.is_negative_margin).toBe(false);
    expect(normal.allowed).toBe(true);

    const negative = evaluateMargin({
      customerCurrency: "USD",
      customerAtoms: 40_000_000n,
      supplierCurrency: "CNY",
      supplierAtoms: 402_000_000n,
      supplierToCustomerFx: R("100", "725"),
      policy: { allow_negative_margin: false },
    });
    expect(negative.normalized_supplier_atoms).toBe(55_448_276n);
    expect(negative.gross_margin_atoms).toBe(-15_448_276n);
    expect(negative.is_negative_margin).toBe(true);
    expect(negative.allowed).toBe(false);
    expect(negative.reason).toBe("negative_margin_blocked");

    const pointsMargin = evaluateMargin({
      customerCurrency: "POINTS",
      customerAtoms: 50_000_000n,
      supplierCurrency: "CNY",
      supplierAtoms: 312_032_000n,
      supplierToCustomerFx: R("4000", "29"),
    });
    expect(pointsMargin.normalized_supplier_atoms).toBe(43_038_897n);
    expect(pointsMargin.gross_margin_atoms).toBe(6_961_103n);
  });
});

describe("V3: time-of-use exact second boundaries, cross-midnight split, and modifier stacking", () => {
  const usage = {
    input_tokens: "100000",
    cached_input_tokens: "50000",
    output_tokens: "25000",
  };

  const offPeakModifier: PriceModifier = {
    id: "deepseek-offpeak-half",
    layer: "PRODUCT",
    kind: "MULTIPLIER",
    stacking: "MULTIPLY",
    priority: 10,
    enabled: true,
    time_windows: [{ timezone: "Asia/Shanghai", start_minute: 30, end_minute: 510 }],
    match: { model: "deepseek-flash" },
    multiplier: R("1", "2"),
  };

  test("V3-1..V3-5: Asia/Shanghai [00:30, 08:30) half-price boundaries and admitted_at freeze", () => {
    const plan = compileRatingPlan({
      rateCards: [DEEPSEEK_CNY_CARD],
      modifiers: [offPeakModifier],
      requireCeilings: true,
    });

    const evalAt = (ratedAt: string) => {
      const snap = resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "deepseek-flash",
        operation: "chat",
        currency: "CNY",
        rated_at: ratedAt,
      });
      return evaluateSnapshotAtoms(snap, usage);
    };

    expect(evalAt("2026-06-15T00:29:59+08:00")).toBe(402_000_000n);
    expect(evalAt("2026-06-15T00:30:00+08:00")).toBe(201_000_000n);
    expect(evalAt("2026-06-15T08:29:59+08:00")).toBe(201_000_000n);
    expect(evalAt("2026-06-15T08:30:00+08:00")).toBe(402_000_000n);

    const frozenSnap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "CNY",
      rated_at: "2026-06-15T08:29:55+08:00",
    });
    expect(evaluateSnapshotAtoms(frozenSnap, usage)).toBe(201_000_000n);
  });

  test("V3-6: cross-midnight split Friday [1320, 1440) + Saturday [0, 360) 6-point check", () => {
    const crossMidnightMod: PriceModifier = {
      id: "fri-night-80",
      layer: "PRODUCT",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 10,
      enabled: true,
      time_windows: [
        { timezone: "Asia/Shanghai", days_of_week: [5], start_minute: 1320, end_minute: 1440 },
        { timezone: "Asia/Shanghai", days_of_week: [6], start_minute: 0, end_minute: 360 },
      ],
      match: { model: "deepseek-flash" },
      multiplier: R("4", "5"),
    };
    const plan = compileRatingPlan({
      rateCards: [DEEPSEEK_CNY_CARD],
      modifiers: [crossMidnightMod],
      requireCeilings: true,
    });
    const evalAt = (ratedAt: string) =>
      evaluateSnapshotAtoms(
        resolvePricingSnapshot(plan, {
          side: "CUSTOMER",
          model: "deepseek-flash",
          operation: "chat",
          currency: "CNY",
          rated_at: ratedAt,
        }),
        usage,
      );

    expect(evalAt("2026-06-19T21:59:59+08:00")).toBe(402_000_000n);
    expect(evalAt("2026-06-19T22:00:00+08:00")).toBe(321_600_000n);
    expect(evalAt("2026-06-19T23:59:59+08:00")).toBe(321_600_000n);
    expect(evalAt("2026-06-20T00:00:00+08:00")).toBe(321_600_000n);
    expect(evalAt("2026-06-20T05:59:59+08:00")).toBe(321_600_000n);
    expect(evalAt("2026-06-20T06:00:00+08:00")).toBe(402_000_000n);
  });

  test("V3-7: PRODUCT off-peak 1/2 stacked with COMMERCIAL BEST_FOR_CUSTOMER (4/5 vs 7/10)", () => {
    const promoA: PriceModifier = {
      id: "promo-a-80",
      layer: "COMMERCIAL",
      kind: "MULTIPLIER",
      stacking: "BEST_FOR_CUSTOMER",
      priority: 10,
      enabled: true,
      match: { model: "deepseek-flash" },
      multiplier: R("4", "5"),
    };
    const orgOverrideB: PriceModifier = {
      id: "org-b-70",
      layer: "COMMERCIAL",
      kind: "MULTIPLIER",
      stacking: "BEST_FOR_CUSTOMER",
      priority: 20,
      enabled: true,
      match: { billing_account_id: "org-vip" },
      multiplier: R("7", "10"),
    };
    const plan = compileRatingPlan({
      rateCards: [DEEPSEEK_CNY_CARD],
      modifiers: [offPeakModifier, promoA, orgOverrideB],
      requireCeilings: true,
    });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "CNY",
      billing_account_id: "org-vip",
      rated_at: "2026-06-15T02:00:00+08:00",
    });
    expect(snap.combined_multiplier).toEqual(R("7", "20"));
    expect(evaluateSnapshotAtoms(snap, usage)).toBe(140_700_000n);
  });

  test("V3-8: EXCLUSIVE modifier priority 10 (9/10) supersedes same-layer MULTIPLY priority 20 (1/2)", () => {
    const exclusiveMod: PriceModifier = {
      id: "comm-exclusive-90",
      layer: "COMMERCIAL",
      kind: "MULTIPLIER",
      stacking: "EXCLUSIVE",
      priority: 10,
      enabled: true,
      match: { model: "deepseek-flash" },
      multiplier: R("9", "10"),
    };
    const multiplyMod: PriceModifier = {
      id: "comm-multiply-50",
      layer: "COMMERCIAL",
      kind: "MULTIPLIER",
      stacking: "MULTIPLY",
      priority: 20,
      enabled: true,
      match: { model: "deepseek-flash" },
      multiplier: R("1", "2"),
    };
    const plan = compileRatingPlan({
      rateCards: [DEEPSEEK_CNY_CARD],
      modifiers: [exclusiveMod, multiplyMod],
      requireCeilings: true,
    });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "deepseek-flash",
      operation: "chat",
      currency: "CNY",
      rated_at: "2026-06-15T12:00:00+08:00",
    });
    expect(snap.combined_multiplier).toEqual(R("9", "10"));
    expect(evaluateSnapshotAtoms(snap, usage)).toBe(361_800_000n);
  });
});
