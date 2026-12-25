import { describe, expect, test } from "bun:test";
import {
  DomainError,
  compileFormulaSpec,
  compileRatingPlan,
  compileSnapshot,
  DEFAULT_CURRENCY_DECIMALS,
  deriveFormulaDisplayRates,
  evaluateCompiledSnapshotInternal,
  evaluateSnapshotAtoms,
  perMillionRateToAtomRational,
  previewAndValidateFormula,
  quoteCompiledSnapshotReservation,
  resolvePricingSnapshot,
  type RateCard,
} from "../index.ts";

const RATED_AT = "2026-12-22T12:00:00.000Z";

describe("V11 Formula & Multi-Resource Pricing Kernel (V11-1..V11-6, V11-10)", () => {
  test("V11-1: exact rational formula evaluation, named term breakdown, and static safety rejections", () => {
    const card: RateCard = {
      id: "rc-formula-text",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "deepseek-flash",
      operation: "*",
      rates: {},
      ceilings: { input_tokens: "1000000", output_tokens: "65536" },
      formula: {
        version: 1,
        mode: "expression",
        expr: `
          in_cost = input_tokens * 0.30 / 1M
          out_cost = output_tokens * 1.20 / 1M
          total = in_cost + out_cost
        `,
      },
    };
    const plan = compileRatingPlan({
      rateCards: [card],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "deepseek-flash",
        operation: "chat",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );

    const breakdown = evaluateCompiledSnapshotInternal(
      snap,
      { input_tokens: "123456", output_tokens: "7890" },
      { collectBreakdown: true },
    );
    expect(breakdown.total_atoms).toBe(46_504_800n);
    expect(breakdown.components).toHaveLength(2);
    expect(breakdown.components[0]?.dimension).toBe("in_cost");
    expect(breakdown.components[0]?.curve).toBe("FORMULA");
    expect(breakdown.components[1]?.dimension).toBe("out_cost");

    expect(() =>
      compileFormulaSpec({ version: 1, mode: "expression", expr: "1 / input_tokens" }, "CUSTOMER"),
    ).toThrow(/positive constant divisor/);
    expect(() =>
      compileFormulaSpec({ version: 1, mode: "expression", expr: "if(123, 1, 2)" }, "CUSTOMER"),
    ).toThrow(/boolean/);
    expect(() =>
      compileFormulaSpec(
        { version: 1, mode: "expression", expr: "custom.undeclared * 2" },
        "CUSTOMER",
      ),
    ).toThrow(/Undeclared custom metric/);
    expect(() =>
      compileFormulaSpec(
        { version: 1, mode: "cost_plus", expr: "supplier_cost * 1.2" },
        "SUPPLIER",
      ),
    ).toThrow(/only allowed on CUSTOMER/);

    const hugeExpr = Array.from({ length: 140 }, () => "1").join(" + ");
    expect(() =>
      compileFormulaSpec({ version: 1, mode: "expression", expr: hugeExpr }, "CUSTOMER"),
    ).toThrow(/AST nodes/);
  });

  test("V11-2: exact atoms for image megapixels×steps, video compound, audio STT step, and base+overage", () => {
    const imgCard: RateCard = {
      id: "rc-img-mp",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "flux-pro",
      operation: "images",
      rates: {},
      ceilings: {},
      formula: {
        version: 1,
        mode: "expression",
        expr: "ceil(req.megapixels) * req.steps * 0.001",
      },
    };
    const vidCard: RateCard = {
      id: "rc-vid-comp",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "sora-pro",
      operation: "videos",
      rates: {},
      ceilings: { video_seconds: "60" },
      formula: {
        version: 1,
        mode: "expression",
        expr: 'ceil_step(video_seconds, 5) * (attrs.resolution == "1080p" ? 0.08 : 0.05) * (attrs.has_audio ? 1.5 : 1)',
      },
    };
    const sttCard: RateCard = {
      id: "rc-stt-min",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "whisper-v3",
      operation: "transcription",
      rates: {},
      ceilings: { audio_seconds: "3600" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "max(15, ceil_step(audio_seconds, 1)) * 0.0001",
      },
    };
    const overageCard: RateCard = {
      id: "rc-overage",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "base-overage",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "128000", output_tokens: "16384" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "0.005 + max(0, output_tokens - 1000) * 1.20 / 1M",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [imgCard, vidCard, sttCard, overageCard],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });

    const imgSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "flux-pro",
        operation: "images",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );
    const imgCost = evaluateCompiledSnapshotInternal(
      imgSnap,
      { images: "1" },
      { requestMetrics: { n: "1", width: "1024", height: "2048", megapixels: "2", steps: "25" } },
    );
    expect(imgCost.total_atoms).toBe(50_000_000n);
    const imgReserve = quoteCompiledSnapshotReservation(
      imgSnap,
      {
        images: 1,
        requestMetrics: { n: "1", width: "1024", height: "2048", megapixels: "2", steps: "25" },
      },
      "zero",
    );
    expect(BigInt(imgReserve.amount_atoms)).toBe(50_000_000n);

    const vidSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "sora-pro",
        operation: "videos",
        currency: "USD",
        rated_at: RATED_AT,
        attrs: { resolution: "1080p", has_audio: true },
      }),
    );
    const vidCost = evaluateCompiledSnapshotInternal(vidSnap, { video_seconds: "7" });
    expect(vidCost.total_atoms).toBe(1_200_000_000n);
    const vidReserve = quoteCompiledSnapshotReservation(
      vidSnap,
      { durationSeconds: { video_seconds: "7" }, attrs: { resolution: "1080p", has_audio: true } },
      "zero",
    );
    expect(BigInt(vidReserve.amount_atoms)).toBe(1_200_000_000n);

    const sttSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "whisper-v3",
        operation: "transcription",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );
    expect(evaluateCompiledSnapshotInternal(sttSnap, { audio_seconds: "6" }).total_atoms).toBe(
      1_500_000n,
    );

    const ovSnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "base-overage",
        operation: "chat",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );
    expect(
      evaluateCompiledSnapshotInternal(ovSnap, { input_tokens: "100", output_tokens: "500" })
        .total_atoms,
    ).toBe(5_000_000n);
    expect(
      evaluateCompiledSnapshotInternal(ovSnap, { input_tokens: "100", output_tokens: "3000" })
        .total_atoms,
    ).toBe(7_400_000n);
  });

  test("V11-3: context cliff formula + 0.5x modifier + USD->CNY FX composition", () => {
    const card: RateCard = {
      id: "rc-cliff-fx",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "claude-cliff",
      operation: "messages",
      rates: {},
      ceilings: { input_tokens: "500000", cached_input_tokens: "500000", output_tokens: "65536" },
      formula: {
        version: 1,
        mode: "expression",
        expr: `
          ctx = input_tokens + cached_input_tokens
          total = if(ctx > 128K, input_tokens * 0.60 / 1M + output_tokens * 2.40 / 1M, input_tokens * 0.30 / 1M + output_tokens * 1.20 / 1M)
        `,
      },
    };
    const plan = compileRatingPlan({
      rateCards: [card],
      modifiers: [
        {
          id: "mod-offpeak",
          layer: "PRODUCT",
          kind: "MULTIPLIER",
          stacking: "MULTIPLY",
          priority: 10,
          enabled: true,
          match: { side: "CUSTOMER", model: "claude-cliff" },
          multiplier: { numerator: "1", denominator: "2" },
        },
      ],
      fxRates: [
        {
          id: "fx-usd-cny",
          base_currency: "USD",
          quote_currency: "CNY",
          rate: { numerator: "725", denominator: "100" },
        },
      ],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "claude-cliff",
        operation: "messages",
        currency: "CNY",
        rated_at: RATED_AT,
      }),
    );

    const low = evaluateCompiledSnapshotInternal(snap, {
      input_tokens: "128000",
      cached_input_tokens: "0",
      output_tokens: "1000",
    });
    const expectedLow = ((128_000n * 300n + 1_000n * 1200n) * 725n + 199n) / 200n;
    expect(low.total_atoms).toBe(expectedLow);

    const high = evaluateCompiledSnapshotInternal(snap, {
      input_tokens: "128001",
      cached_input_tokens: "0",
      output_tokens: "1000",
    });
    const expectedHigh = ((128_001n * 600n + 1_000n * 2400n) * 725n + 199n) / 200n;
    expect(high.total_atoms).toBe(expectedHigh);
  });

  test("V11-4 & V11-5: simplex-corner reservation without over-hold, guardrail rejections, and reserve_expr", () => {
    const card: RateCard = {
      id: "rc-cache-res",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "ds-cache",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "128000", cached_input_tokens: "128000", output_tokens: "8192" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "input_tokens * 0.30 / 1M + cached_input_tokens * 0.006 / 1M + output_tokens * 1.20 / 1M",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [card],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "ds-cache",
        operation: "chat",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );
    const quote = quoteCompiledSnapshotReservation(snap, { estimatedInputTokens: 10_000 }, 2_000);
    expect(BigInt(quote.amount_atoms)).toBe(10_000n * 300n + 2_000n * 1200n);

    const negPreview = previewAndValidateFormula({
      spec: { version: 1, mode: "expression", expr: "-0.01" },
      side: "CUSTOMER",
      currency: "USD",
      operation: "chat",
    });
    expect(negPreview.valid).toBe(false);
    expect(negPreview.checks.find((c) => c.id === "non_negative")?.ok).toBe(false);

    const underReserve = previewAndValidateFormula({
      spec: {
        version: 1,
        mode: "expression",
        expr: "0.05",
        reserve_expr: "0.0001",
      },
      side: "CUSTOMER",
      currency: "USD",
      operation: "chat",
    });
    expect(underReserve.valid).toBe(false);
    expect(underReserve.checks.find((c) => c.id === "reserve_soundness")?.ok).toBe(false);

    const validExplicitReserve = previewAndValidateFormula({
      spec: {
        version: 1,
        mode: "expression",
        expr: "0.005 + max(0, output_tokens - 1000) * 1.20 / 1M",
        reserve_expr: "0.005 + output_tokens * 1.20 / 1M",
      },
      side: "CUSTOMER",
      currency: "USD",
      operation: "chat",
    });
    expect(validExplicitReserve.valid).toBe(true);
  });

  test("V11-6 & V11-10: baseline supplier_cost cost-plus + FX + display rates derivation", () => {
    const supCard: RateCard = {
      id: "rc-sup-base",
      side: "SUPPLIER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-plus",
      operation: "*",
      rates: {
        input_tokens: perMillionRateToAtomRational("1.00", "USD"),
        output_tokens: perMillionRateToAtomRational("4.00", "USD"),
      },
      ceilings: { input_tokens: "128000", output_tokens: "16384" },
    };
    const custCard: RateCard = {
      id: "rc-cust-plus",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-plus",
      operation: "*",
      rates: {},
      ceilings: { input_tokens: "128000", output_tokens: "16384" },
      formula: {
        version: 1,
        mode: "cost_plus",
        expr: "supplier_cost * 1.20 + 0.0001",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [supCard, custCard],
      fxRates: [
        {
          id: "fx-usd-cny",
          base_currency: "USD",
          quote_currency: "CNY",
          rate: { numerator: "725", denominator: "100" },
        },
      ],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });

    const cnySnap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "gpt-plus",
        operation: "chat",
        currency: "CNY",
        rated_at: RATED_AT,
        channel_id: "ch-discounted-80pct",
      }),
    );
    const res = evaluateCompiledSnapshotInternal(cnySnap, {
      input_tokens: "10000",
      output_tokens: "2000",
    });
    expect(res.total_atoms).toBe(157_325_000n);

    const dispAuto = deriveFormulaDisplayRates({
      formula: cnySnap.card.formula!,
      evaluateBaselineSupplier: ({ usage }) => {
        const b = evaluateCompiledSnapshotInternal(cnySnap.baselineSupplier!, usage);
        return {
          actualMajor: { numerator: b.total_atoms, denominator: 1_000_000_000n },
          reserveMajor: { numerator: b.total_atoms, denominator: 1_000_000_000n },
          actualAtomsInCustomerCurrency: b.total_atoms,
        };
      },
    });
    expect(dispAuto.prompt).toBe("0.0000012");
    expect(dispAuto.completion).toBe("0.0000048");

    const explicitDisplay = deriveFormulaDisplayRates({
      formula: compileFormulaSpec(
        {
          version: 1,
          mode: "expression",
          expr: "input_tokens * 0.30 / 1M + output_tokens * 1.20 / 1M",
          display_summary: { prompt: "0.35", completion: "1.40" },
        },
        "CUSTOMER",
      ),
    });
    expect(explicitDisplay.prompt).toBe("0.00000035");
    expect(explicitDisplay.completion).toBe("0.0000014");
  });

  test("Formula DSL parses exact scientific notation (1e6, 2.5e-4) and rejects out-of-range exponents", () => {
    const compiled = compileFormulaSpec(
      {
        version: 1,
        mode: "expression",
        expr: "input_tokens / 1e6 * 2.5 + output_tokens * 1.2e-5 + 5e-4",
      },
      "CUSTOMER",
    );
    const snap = compileSnapshot(
      resolvePricingSnapshot(
        compileRatingPlan({
          rateCards: [
            {
              id: "rc-sci",
              side: "CUSTOMER",
              currency: "USD",
              basis: "PROVIDER_USAGE",
              model: "sci-model",
              operation: "chat",
              rates: {},
              ceilings: { input_tokens: "128000", output_tokens: "16384" },
              formula: compiled.raw,
            },
          ],
          currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
        }),
        {
          side: "CUSTOMER",
          model: "sci-model",
          operation: "chat",
          currency: "USD",
          rated_at: RATED_AT,
        },
      ),
    );
    const res = evaluateCompiledSnapshotInternal(snap, {
      input_tokens: "100000",
      output_tokens: "1000",
    });
    expect(res.total_atoms).toBe(262_500_000n);
    expect(() =>
      compileFormulaSpec(
        { version: 1, mode: "expression", expr: "1e99 * input_tokens" },
        "CUSTOMER",
      ),
    ).toThrow(/Exponent out of range/);
  });

  test("symptom: simplex-corner formula reservation under-reserves step partial-cache and non-monotone formulas while keeping linear cache formulas tight", () => {
    const buildSnap = (id: string, expr: string, ceilings?: RateCard["ceilings"]) => {
      const card: RateCard = {
        id,
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        model: id,
        operation: "chat",
        rates: {},
        ceilings: ceilings ?? {
          input_tokens: "128000",
          cached_input_tokens: "128000",
          cache_write_tokens: "128000",
          cache_write_5m_tokens: "128000",
          output_tokens: "8192",
        },
        formula: { version: 1, mode: "expression", expr },
      };
      const plan = compileRatingPlan({
        rateCards: [card],
        currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
      });
      return compileSnapshot(
        resolvePricingSnapshot(plan, {
          side: "CUSTOMER",
          model: id,
          operation: "chat",
          currency: "USD",
          rated_at: RATED_AT,
        }),
      );
    };

    const linearSnap = buildSnap(
      "linear-cache",
      "input_tokens / 1e6 * 3 + cached_input_tokens / 1e6 * 0.3 + output_tokens / 1e6 * 15",
    );
    const linearQuote = quoteCompiledSnapshotReservation(
      linearSnap,
      { estimatedInputTokens: 10_000 },
      2_000,
    );
    expect(BigInt(linearQuote.amount_atoms)).toBe(60_000_000n);

    const stepSnap = buildSnap(
      "step-partial-cache",
      "ceil_step(input_tokens, 1000) * 0.005 + ceil_step(cached_input_tokens, 1000) * 0.001",
    );
    const stepActual = evaluateCompiledSnapshotInternal(stepSnap, {
      input_tokens: "500",
      cached_input_tokens: "500",
    }).total_atoms;
    expect(stepActual).toBe(6_000_000_000n);
    const stepReserve = quoteCompiledSnapshotReservation(
      stepSnap,
      { estimatedInputTokens: 1_000 },
      "zero",
    );
    expect(BigInt(stepReserve.amount_atoms)).toBeGreaterThanOrEqual(stepActual);
    expect(BigInt(stepReserve.amount_atoms)).toBe(6_000_000_000n);

    const nonMonotoneSnap = buildSnap(
      "non-monotone-base",
      "if(input_tokens < 500, 5, input_tokens * 0.001)",
    );
    const nonMonotoneActual = evaluateCompiledSnapshotInternal(nonMonotoneSnap, {
      input_tokens: "400",
    }).total_atoms;
    expect(nonMonotoneActual).toBe(5_000_000_000n);
    const nonMonotoneReserve = quoteCompiledSnapshotReservation(
      nonMonotoneSnap,
      { estimatedInputTokens: 1_000 },
      "zero",
    );
    expect(BigInt(nonMonotoneReserve.amount_atoms)).toBeGreaterThanOrEqual(nonMonotoneActual);
    expect(BigInt(nonMonotoneReserve.amount_atoms)).toBe(5_000_000_000n);

    const concaveSnap = buildSnap("concave-min", "min(input_tokens, cached_input_tokens) * 0.01");
    const concaveActual = evaluateCompiledSnapshotInternal(concaveSnap, {
      input_tokens: "500",
      cached_input_tokens: "500",
    }).total_atoms;
    const concaveReserve = quoteCompiledSnapshotReservation(
      concaveSnap,
      { estimatedInputTokens: 1_000 },
      "zero",
    );
    expect(BigInt(concaveReserve.amount_atoms)).toBeGreaterThanOrEqual(concaveActual);

    const overlapCacheSnap = buildSnap(
      "overlap-cache",
      "cache_write_tokens * 0.001 + cache_write_5m_tokens * 0.002",
    );
    const overlapActual = evaluateCompiledSnapshotInternal(overlapCacheSnap, {
      cache_write_tokens: "1000",
      cache_write_5m_tokens: "1000",
    }).total_atoms;
    const overlapReserve = quoteCompiledSnapshotReservation(
      overlapCacheSnap,
      { estimatedInputTokens: 1_000 },
      "zero",
    );
    expect(BigInt(overlapReserve.amount_atoms)).toBeGreaterThanOrEqual(overlapActual);
  });

  test("symptom: formula reservation treats numeric outputBound 0 as zero instead of falling back to output ceiling and skips input/output ceiling validation", () => {
    const card: RateCard = {
      id: "rc-formula-ceilings",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "ceil-formula",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "1000", output_tokens: "500" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "input_tokens / 1e6 * 1 + output_tokens / 1e6 * 10",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [card],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = compileSnapshot(
      resolvePricingSnapshot(plan, {
        side: "CUSTOMER",
        model: "ceil-formula",
        operation: "chat",
        currency: "USD",
        rated_at: RATED_AT,
      }),
    );

    const zeroExplicit = quoteCompiledSnapshotReservation(
      snap,
      { estimatedInputTokens: 100 },
      "zero",
    );
    expect(BigInt(zeroExplicit.amount_atoms)).toBe(100_000n);

    const numericZeroFallback = quoteCompiledSnapshotReservation(
      snap,
      { estimatedInputTokens: 100 },
      0,
    );
    expect(BigInt(numericZeroFallback.amount_atoms)).toBe(100_000n + 500n * 10_000n);

    expect(() =>
      quoteCompiledSnapshotReservation(
        snap,
        { estimatedInputTokens: 100, visibleInputTokens: 1001 },
        100,
      ),
    ).toThrow(expect.objectContaining({ code: "input_reservation_ceiling" }));

    expect(() =>
      quoteCompiledSnapshotReservation(snap, { estimatedInputTokens: 100 }, 501),
    ).toThrow(expect.objectContaining({ code: "billing_ceiling" }));
  });

  test("symptom: attrs.thinking_mode compiles as boolean, scientific-notation numeric attrs evaluate accurately, and invalid non-empty metric strings fail closed", () => {
    const thinkingCard: RateCard = {
      id: "rc-thinking",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "think-model",
      operation: "chat",
      rates: {},
      ceilings: { input_tokens: "10000", output_tokens: "4000" },
      formula: {
        version: 1,
        mode: "expression",
        expr: "output_tokens / 1e6 * if(attrs.thinking_mode, 20, 5) + attrs.duration * 1",
      },
    };
    const plan = compileRatingPlan({
      rateCards: [thinkingCard],
      currencyDecimals: DEFAULT_CURRENCY_DECIMALS,
    });
    const snap = resolvePricingSnapshot(plan, {
      side: "CUSTOMER",
      model: "think-model",
      operation: "chat",
      currency: "USD",
      rated_at: RATED_AT,
    });

    expect(
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "1000" },
        { attrs: { thinking_mode: true, duration: 1e-7 } },
      ),
    ).toBe(20_000_100n);

    expect(
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "1000" },
        { attrs: { thinking_mode: false } },
      ),
    ).toBe(5_000_000n);

    expect(
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "0" },
        { attrs: { duration: 1e21 } },
      ),
    ).toBe(10n ** 30n);

    expect(
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "0" },
        { attrs: { duration: "" } },
      ),
    ).toBe(0n);

    expect(() =>
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "0" },
        { attrs: { duration: "not-a-number" } },
      ),
    ).toThrow(DomainError);

    expect(() =>
      evaluateSnapshotAtoms(
        snap,
        { input_tokens: "0", output_tokens: "0" },
        { attrs: { duration: "not-a-number" } },
      ),
    ).toThrow(expect.objectContaining({ code: "invalid_formula_metric" }));

    const preview = previewAndValidateFormula({
      spec: thinkingCard.formula!,
      side: "CUSTOMER",
      currency: "USD",
      operation: "chat",
    });
    expect(preview.valid).toBe(true);
    for (const check of preview.checks) {
      expect(/[\u4e00-\u9fff]/.test(check.message)).toBe(false);
    }
  });
});
