import { describe, expect, test } from "bun:test";
import {
  clampOutputForBudget,
  computeBundleCostAtoms,
  estimateMaxCostAtoms,
  estimateMaxCostAtomsForBundles,
  getCustomerRateBundle,
  getPriceDigest,
  getSupplierRateBundle,
  type CatalogPricingRecord,
} from "../pricing.ts";

const claudePricing: CatalogPricingRecord = {
  id: "price-claude",
  modelId: "model-claude",
  version: 2,
  effectiveFrom: "2026-01-01T00:00:00Z",
  supplierRatesUsd: {
    input: "3.00",
    output: "15.00",
    cache_read: "0.30",
    cache_write_5m: "3.75",
    cache_write_1h: "6.00",
    reasoning: "20.00",
  },
  customerRatesUsd: {
    input: "4.00",
    output: "20.00",
    cache_read: "0.40",
    cache_write_5m: "5.00",
    cache_write_1h: "8.00",
    reasoning: "25.00",
  },
  customerRatesPoints: null,
  source: "MANUAL",
};

const explicitPointsPricing: CatalogPricingRecord = {
  id: "price-pts",
  modelId: "model-pts",
  version: 1,
  effectiveFrom: "2026-01-01T00:00:00Z",
  supplierRatesUsd: { input: "1.00", output: "2.00" },
  customerRatesUsd: { input: "2.00", output: "4.00" },
  customerRatesPoints: { input: "1500", output: "3000" },
  source: "MANUAL",
};

describe("Gateway exact dual-currency pricing and budget clamping", () => {
  test("computes exact USD (9 decimals) costs including split 5m/1h cache writes and reasoning", () => {
    const usdBundle = getCustomerRateBundle(claudePricing, "USD", 1_000n);
    const cost = computeBundleCostAtoms(
      {
        input_tokens: "1000",
        cached_input_tokens: "2000",
        cache_write_5m_tokens: "1000",
        cache_write_1h_tokens: "1000",
        output_tokens: "1500",
        reasoning_tokens: "500",
      },
      usdBundle,
    );
    const expected = 4_000_000n + 800_000n + 5_000_000n + 8_000_000n + 20_000_000n + 12_500_000n;
    expect(cost).toBe(expected);
  });

  test("converts USD pricing to POINTS (6 decimals) via pointsPerUsd or uses explicit customerRatesPoints", () => {
    const convertedPts = getCustomerRateBundle(claudePricing, "POINTS", 1_000n);
    const costConverted = computeBundleCostAtoms(
      { input_tokens: "1000", output_tokens: "1000" },
      convertedPts,
    );
    expect(costConverted).toBe(4_000_000n + 20_000_000n);

    const halfRatePts = getCustomerRateBundle(claudePricing, "POINTS", 500n);
    const costHalf = computeBundleCostAtoms(
      { input_tokens: "1000", output_tokens: "1000" },
      halfRatePts,
    );
    expect(costHalf).toBe(2_000_000n + 10_000_000n);

    const explicitPts = getCustomerRateBundle(explicitPointsPricing, "POINTS", 1_000n);
    const costExplicit = computeBundleCostAtoms(
      { input_tokens: "1000", output_tokens: "1000" },
      explicitPts,
    );
    expect(costExplicit).toBe(1_500_000n + 3_000_000n);
  });

  test("scales supplier USD cost by channel cost_multiplier_bps and caches WeakMap priceDigest", () => {
    const base = getSupplierRateBundle(claudePricing, 10_000);
    const discounted = getSupplierRateBundle(claudePricing, 7_500);
    const baseCost = computeBundleCostAtoms({ input_tokens: "1000", output_tokens: "1000" }, base);
    const discCost = computeBundleCostAtoms(
      { input_tokens: "1000", output_tokens: "1000" },
      discounted,
    );
    expect(baseCost).toBe(3_000_000n + 15_000_000n);
    expect(discCost).toBe((baseCost * 7_500n) / 10_000n);

    const digest1 = getPriceDigest(claudePricing);
    const digest2 = getPriceDigest(claudePricing);
    const otherDigest = getPriceDigest(explicitPointsPricing);
    expect(digest1).toBe(digest2);
    expect(digest1).not.toBe(otherDigest);
    expect(digest1.length).toBe(64);
  });

  test("H6: estimateMaxCostAtoms accounts for worst-case 2x 1h cache write rate and reasoning rate", () => {
    const usdBundle = getCustomerRateBundle(claudePricing, "USD", 1_000n);
    const maxEst = estimateMaxCostAtoms(usdBundle, 1_000, 1_000);
    expect(maxEst).toBe(8_000_000n + 25_000_000n);

    const standardBundle = getCustomerRateBundle(explicitPointsPricing, "USD", 1_000n);
    expect(estimateMaxCostAtoms(standardBundle, 1_000, 1_000)).toBe(2_000_000n + 4_000_000n);
  });

  test("C3: multi-bundle estimation and budget clamping covers most expensive candidate model", () => {
    const cheapBundle = getCustomerRateBundle(explicitPointsPricing, "USD", 1_000n);
    const expensiveBundle = getCustomerRateBundle(claudePricing, "USD", 1_000n);
    const maxAcross = estimateMaxCostAtomsForBundles([cheapBundle, expensiveBundle], 1_000, 1_000);
    expect(maxAcross).toBe(33_000_000n);

    const clamped = clampOutputForBudget({
      bundles: [cheapBundle, expensiveBundle],
      estimatedInputTokens: 1_000,
      requestedOutputBound: 1_000,
      availableBudgetAtoms: 13_000_000n,
      minClampedOutputTokens: 16,
    });
    expect(clamped.affordable).toBe(true);
    expect(clamped.clamped).toBe(true);
    expect(clamped.outputBound).toBe(200);
    expect(clamped.maxEstAtoms).toBeLessThanOrEqual(13_000_000n);
  });

  test("clampOutputForBudget clamps max output tokens to fit tight budget and rejects unaffordable requests", () => {
    const usdBundle = getCustomerRateBundle(explicitPointsPricing, "USD", 1_000n);

    const ample = clampOutputForBudget({
      bundle: usdBundle,
      estimatedInputTokens: 1_000,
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

    const tight = clampOutputForBudget({
      bundle: usdBundle,
      estimatedInputTokens: 1_000,
      requestedOutputBound: 4_000,
      availableBudgetAtoms: 3_000_000n,
      minClampedOutputTokens: 64,
    });
    expect(tight.affordable).toBe(true);
    expect(tight.clamped).toBe(true);
    expect(tight.outputBound).toBe(250);
    expect(tight.maxEstAtoms).toBeLessThanOrEqual(3_000_000n);

    const tooSmall = clampOutputForBudget({
      bundle: usdBundle,
      estimatedInputTokens: 1_000,
      requestedOutputBound: 4_000,
      availableBudgetAtoms: 2_100_000n,
      minClampedOutputTokens: 64,
    });
    expect(tooSmall.affordable).toBe(false);

    const belowRequired = clampOutputForBudget({
      bundle: usdBundle,
      estimatedInputTokens: 1_000,
      requestedOutputBound: 4_000,
      availableBudgetAtoms: 3_000_000n,
      minClampedOutputTokens: 64,
      requiredOutputTokens: 500,
    });
    expect(belowRequired.affordable).toBe(false);
  });

  test("prices per-image media_units accurately in USD and POINTS and accounts for images in reservation estimates", () => {
    const imagePricing: CatalogPricingRecord = {
      id: "price-img",
      modelId: "model-img",
      version: 1,
      effectiveFrom: "2026-01-01T00:00:00Z",
      supplierRatesUsd: { image: "0.04" },
      customerRatesUsd: { image: "0.06" },
      customerRatesPoints: null,
      source: "MANUAL",
    };
    const usdBundle = getCustomerRateBundle(imagePricing, "USD", 1_000n);
    const ptsBundle = getCustomerRateBundle(imagePricing, "POINTS", 1_000n);
    const supBundle = getSupplierRateBundle(imagePricing, 10_000);
    expect(computeBundleCostAtoms({ images: "3" }, usdBundle)).toBe(180_000_000n);
    expect(computeBundleCostAtoms({ images: "3" }, ptsBundle)).toBe(180_000_000n);
    expect(computeBundleCostAtoms({ images: "3" }, supBundle)).toBe(120_000_000n);
    expect(estimateMaxCostAtoms(usdBundle, 0, 0, 2)).toBe(120_000_000n);
  });
});
