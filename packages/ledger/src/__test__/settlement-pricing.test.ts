import { describe, expect, test } from "bun:test";
import type { Pricing, PricingSnapshot } from "@gateway/kernel";
import {
  parseSettlementLanes,
  pgTextArray,
  resolveSettlementLanes,
  sha256Hex,
  supplierCellsPerLane,
} from "../funds.ts";
import { freezePriceDigests, priceDigest } from "../settlement-pricing.ts";

function makeSnapshot(numerator: string): PricingSnapshot {
  return {
    version: 1,
    rated_at: "2026-12-21T00:00:00.000Z",
    side: "CUSTOMER",
    currency: "USD",
    base_currency: "USD",
    rate_card_id: "00000000-0000-4000-8000-000000000001",
    basis: "PROVIDER_USAGE",
    effective_card: {
      id: "00000000-0000-4000-8000-000000000001",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates: {
        input_tokens: { numerator, denominator: "1" },
        output_tokens: { numerator: "20", denominator: "1" },
      },
      ceilings: { input_tokens: "1000", output_tokens: "256" },
    },
    matched_matrix_index: null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    combined_multiplier: { numerator: "1", denominator: "1" },
  };
}

function deepFreeze<T>(value: T): T {
  if (value === null || typeof value !== "object" || Object.isFrozen(value)) return value;
  for (const child of Object.values(value as Record<string, unknown>)) deepFreeze(child);
  return Object.freeze(value);
}

describe("priceDigest WeakMap caching", () => {
  test("computes identical digests for deeply frozen rates and separates distinct currency/basis keys", () => {
    const rates = deepFreeze({
      input_tokens: { numerator: "10", denominator: "1" },
      output_tokens: { numerator: "20", denominator: "1" },
    });
    const usdUsage: Pricing = { currency: "USD", rates };
    const eurUsage: Pricing = { currency: "EUR", rates };

    const expectedUsdUsage = sha256Hex({
      currency: "USD",
      basis: "PROVIDER_USAGE",
      rates,
    });
    const expectedUsdReq = sha256Hex({
      currency: "USD",
      basis: "REQUEST_COMPLETION",
      rates,
    });
    const expectedEurUsage = sha256Hex({
      currency: "EUR",
      basis: "PROVIDER_USAGE",
      rates,
    });

    expect(priceDigest(usdUsage, "PROVIDER_USAGE")).toBe(expectedUsdUsage);
    expect(priceDigest(usdUsage, "PROVIDER_USAGE")).toBe(expectedUsdUsage);
    expect(priceDigest(usdUsage, "REQUEST_COMPLETION")).toBe(expectedUsdReq);
    expect(priceDigest(eurUsage, "PROVIDER_USAGE")).toBe(expectedEurUsage);
    expect(expectedUsdUsage).not.toBe(expectedUsdReq);
    expect(expectedUsdUsage).not.toBe(expectedEurUsage);
  });

  test("never returns a stale digest when unfrozen or shallow-frozen rates are mutated", () => {
    const unfrozenRates: Pricing["rates"] = {
      input_tokens: { numerator: "10", denominator: "1" },
      output_tokens: { numerator: "20", denominator: "1" },
    };
    const pricing: Pricing = { currency: "USD", rates: unfrozenRates };
    const before = priceDigest(pricing, "PROVIDER_USAGE");
    unfrozenRates.input_tokens = { numerator: "99", denominator: "1" };
    const after = priceDigest(pricing, "PROVIDER_USAGE");
    expect(after).not.toBe(before);
    expect(after).toBe(
      sha256Hex({ currency: "USD", basis: "PROVIDER_USAGE", rates: unfrozenRates }),
    );

    const mutableEntry = { numerator: "10", denominator: "1" };
    const shallowFrozenRates = Object.freeze({ input_tokens: mutableEntry });
    const shallowPricing: Pricing = { currency: "USD", rates: shallowFrozenRates };
    const shallowBefore = priceDigest(shallowPricing, "PROVIDER_USAGE");
    mutableEntry.numerator = "77";
    const shallowAfter = priceDigest(shallowPricing, "PROVIDER_USAGE");
    expect(shallowAfter).not.toBe(shallowBefore);
    expect(shallowAfter).toBe(
      sha256Hex({ currency: "USD", basis: "PROVIDER_USAGE", rates: shallowFrozenRates }),
    );
  });

  test("caches deeply frozen snapshots and recomputes mutated unfrozen snapshots", () => {
    const frozenSnap = deepFreeze(makeSnapshot("10"));
    const expectedFrozen = sha256Hex(frozenSnap);
    const dummyPricing: Pricing = { currency: "USD", rates: {} };
    expect(priceDigest(dummyPricing, "PROVIDER_USAGE", frozenSnap)).toBe(expectedFrozen);
    expect(priceDigest(dummyPricing, "PROVIDER_USAGE", frozenSnap)).toBe(expectedFrozen);

    const mutableSnap = makeSnapshot("10");
    const snapBefore = priceDigest(dummyPricing, "PROVIDER_USAGE", mutableSnap);
    mutableSnap.effective_card.rates.input_tokens = { numerator: "42", denominator: "1" };
    const snapAfter = priceDigest(dummyPricing, "PROVIDER_USAGE", mutableSnap);
    expect(snapAfter).not.toBe(snapBefore);
    expect(snapAfter).toBe(sha256Hex(mutableSnap));

    const tierDefault = deepFreeze(makeSnapshot("15"));
    const tierFlex = deepFreeze(makeSnapshot("8"));
    const frozenDigests = freezePriceDigests(
      {
        customer: { currency: "USD", rates: deepFreeze({}), basis: "PROVIDER_USAGE" },
        supplier: { currency: "USD", rates: deepFreeze({}), basis: "PROVIDER_USAGE" },
        supplier_tiers: new Map<string | undefined, PricingSnapshot>([
          [undefined, tierDefault],
          ["flex", tierFlex],
        ]),
      },
      frozenSnap,
      tierDefault,
    );
    expect(frozenDigests.customer).toBe(expectedFrozen);
    expect(frozenDigests.supplier).toBe(sha256Hex(tierDefault));
    expect(frozenDigests.tiers).toEqual({
      "": sha256Hex(tierDefault),
      flex: sha256Hex(tierFlex),
    });
  });
});

describe("pgTextArray and parseSettlementLanes", () => {
  test("pgTextArray matches exact quoting for fast-path ASCII and escaped special characters", () => {
    const samples: (string | null)[] = [
      null,
      "",
      "NULL",
      "01950000-0000-7000-8000-000000000001",
      "123456789",
      "a,b",
      "{nested}",
      'say "hi"',
      "path\\to\\file",
      'both\\"escaped',
      "utf8-中文",
    ];
    expect(pgTextArray(samples)).toBe(
      '{NULL,"","NULL","01950000-0000-7000-8000-000000000001","123456789","a,b","{nested}","say \\"hi\\"","path\\\\to\\\\file","both\\\\\\"escaped","utf8-中文"}',
    );
    expect(pgTextArray([])).toBe("{}");
  });

  test("parseSettlementLanes and resolveSettlementLanes enforce mode defaults and overrides", () => {
    expect(parseSettlementLanes(undefined)).toBe(2);
    expect(parseSettlementLanes("")).toBe(2);
    expect(parseSettlementLanes("1")).toBe(1);
    expect(parseSettlementLanes("2")).toBe(2);
    expect(parseSettlementLanes("4")).toBe(4);
    for (const invalid of ["0", "3", "8", "16", "two", " 2 "]) {
      expect(() => parseSettlementLanes(invalid)).toThrow(/LEDGER_SETTLEMENT_LANES/);
    }
    expect(supplierCellsPerLane(1)).toBe(16);
    expect(supplierCellsPerLane(2)).toBe(8);
    expect(supplierCellsPerLane(4)).toBe(4);

    const prev = process.env.LEDGER_SETTLEMENT_LANES;
    try {
      delete process.env.LEDGER_SETTLEMENT_LANES;
      expect(resolveSettlementLanes("strict")).toBe(4);
      expect(resolveSettlementLanes("leased_fast")).toBe(2);
      expect(resolveSettlementLanes("strict", 1)).toBe(1);
      expect(resolveSettlementLanes("leased_fast", 4)).toBe(4);

      process.env.LEDGER_SETTLEMENT_LANES = "1";
      expect(resolveSettlementLanes("strict")).toBe(1);
      expect(resolveSettlementLanes("leased_fast")).toBe(1);
      expect(resolveSettlementLanes("strict", 2)).toBe(2);

      process.env.LEDGER_SETTLEMENT_LANES = "4";
      expect(resolveSettlementLanes("strict")).toBe(4);
      expect(resolveSettlementLanes("leased_fast")).toBe(4);

      process.env.LEDGER_SETTLEMENT_LANES = "3";
      expect(() => resolveSettlementLanes("strict")).toThrow(/LEDGER_SETTLEMENT_LANES/);
      expect(resolveSettlementLanes("strict", 2)).toBe(2);
    } finally {
      if (prev === undefined) delete process.env.LEDGER_SETTLEMENT_LANES;
      else process.env.LEDGER_SETTLEMENT_LANES = prev;
    }
  });
});
