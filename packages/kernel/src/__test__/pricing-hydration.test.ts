import { describe, expect, test } from "bun:test";
import {
  backfillCardCeilings,
  compileRatingPlan,
  hydrateModifierMatch,
  hydrateRateCard,
  orgOverridePriority,
  parseJsonField,
  resolveNativeSupplierCurrency,
  type PriceModifier,
  type PricingModelSpec,
  type RateCard,
} from "../index.ts";

const MODEL_A: PricingModelSpec = {
  id: "01960000-0000-7000-8000-000000000001",
  publicId: "gpt-4o",
  contextWindow: 128_000,
  maxOutputTokens: 16_384,
};

const MODELS_BY_ID = new Map<string, PricingModelSpec>([[MODEL_A.id, MODEL_A]]);

describe("kernel pricing hydration primitives", () => {
  test("parseJsonField parses JSON strings and falls back safely on null or invalid JSON", () => {
    expect(parseJsonField<{ a: number }>('{"a":42}', { a: 0 })).toEqual({ a: 42 });
    expect(parseJsonField<{ a: number }>({ a: 7 }, { a: 0 })).toEqual({ a: 7 });
    expect(parseJsonField<{ a: number }>(null, { a: 9 })).toEqual({ a: 9 });
    expect(parseJsonField<{ a: number }>(undefined, { a: 9 })).toEqual({ a: 9 });
    expect(parseJsonField<{ a: number }>("{broken", { a: 5 })).toEqual({ a: 5 });
  });

  test("backfillCardCeilings populates missing dimensions, raises stale token floors, and avoids unnecessary cloning", () => {
    const card: RateCard = {
      id: "card-1",
      side: "CUSTOMER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "gpt-4o",
      operation: "chat",
      rates: {
        input_tokens: { numerator: "100", denominator: "1" },
        output_tokens: { numerator: "400", denominator: "1" },
      },
      ceilings: {
        input_tokens: "32000",
      },
    };
    const hydrated = backfillCardCeilings(card, {
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
    });
    expect(hydrated.ceilings.input_tokens).toBe("200000");
    expect(hydrated.ceilings.output_tokens).toBe("32768");

    const unchanged = backfillCardCeilings(hydrated, {
      contextWindow: 200_000,
      maxOutputTokens: 32_768,
    });
    expect(unchanged).toBe(hydrated);
  });

  test("hydrateRateCard resolves model specs, supports wildcard model, and skips unknown model_id", () => {
    const hydrated = hydrateRateCard(
      {
        id: "pv-1",
        model_id: MODEL_A.id,
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: JSON.stringify({ input_tokens: { numerator: "250", denominator: "1" } }),
        ceilings: "{}",
        pricing_spec: JSON.stringify({ min_charge_atoms: "1000" }),
      },
      MODELS_BY_ID,
    );
    expect(hydrated).not.toBeNull();
    expect(hydrated?.model).toBe("gpt-4o");
    expect(hydrated?.ceilings.input_tokens).toBe("128000");
    expect(hydrated?.min_charge_atoms).toBe("1000");

    const wildcard = hydrateRateCard(
      {
        id: "pv-wild",
        model_id: null,
        operation: "*",
        side: "CUSTOMER",
        currency: "USD",
        basis: "REQUEST_COMPLETION",
        rates: { requests: { numerator: "1000", denominator: "1" } },
        ceilings: {},
        pricing_spec: {},
      },
      MODELS_BY_ID,
    );
    expect(wildcard?.model).toBe("*");
    expect(wildcard?.ceilings.requests).toBe("1");

    const orphaned = hydrateRateCard(
      {
        id: "pv-orphan",
        model_id: "01960000-0000-7000-8000-000000009999",
        operation: "chat",
        side: "CUSTOMER",
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: {},
        ceilings: {},
        pricing_spec: {},
      },
      MODELS_BY_ID,
    );
    expect(orphaned).toBeNull();
  });

  test("hydrateModifierMatch maps model_id, organization_id alias, and primitive attrs while rejecting unknown models", () => {
    const matched = hydrateModifierMatch(
      {
        side: "CUSTOMER",
        model_id: MODEL_A.id,
        organization_id: "org-1",
        execution_mode: "BATCH",
        attrs: { tier: "pro", seats: 5, active: true, nested: { bad: 1 } },
      },
      MODELS_BY_ID,
    );
    expect(matched).toEqual({
      side: "CUSTOMER",
      model: "gpt-4o",
      billing_account_id: "org-1",
      execution_mode: "BATCH",
      attrs: { tier: "pro", seats: 5, active: true },
    });

    expect(
      hydrateModifierMatch({ model_id: "01960000-0000-7000-8000-000000009999" }, MODELS_BY_ID),
    ).toBeNull();
  });

  test("orgOverridePriority ranks exact model+operation highest and global wildcard lowest", () => {
    expect(orgOverridePriority(MODEL_A.id, "chat")).toBe(-400);
    expect(orgOverridePriority(MODEL_A.id, "*")).toBe(-300);
    expect(orgOverridePriority(null, "chat")).toBe(-200);
    expect(orgOverridePriority(null, "*")).toBe(-100);
  });

  test("resolveNativeSupplierCurrency prefers channel EXACT_RATE_CARD override by priority, then most specific card, then USD tie-break", () => {
    const cnyExactCard: RateCard = {
      id: "sup-cny-exact",
      side: "SUPPLIER",
      currency: "CNY",
      basis: "PROVIDER_USAGE",
      model: "gpt-4o",
      operation: "chat",
      rates: { input_tokens: { numerator: "100", denominator: "1" } },
      ceilings: { input_tokens: "128000" },
    };
    const eurChannelCard: RateCard = {
      id: "sup-eur-channel",
      side: "SUPPLIER",
      currency: "EUR",
      basis: "PROVIDER_USAGE",
      model: "gpt-4o",
      operation: "chat",
      rates: { input_tokens: { numerator: "90", denominator: "1" } },
      ceilings: { input_tokens: "128000" },
    };
    const usdWildcardCard: RateCard = {
      id: "sup-usd-wild",
      side: "SUPPLIER",
      currency: "USD",
      basis: "PROVIDER_USAGE",
      model: "*",
      operation: "*",
      rates: { input_tokens: { numerator: "100", denominator: "1" } },
      ceilings: { input_tokens: "128000" },
    };
    const channelOverride: PriceModifier = {
      id: "mod-ch",
      layer: "COMMERCIAL",
      kind: "EXACT_RATE_CARD",
      stacking: "MULTIPLY",
      priority: 10,
      enabled: true,
      match: { side: "SUPPLIER", model: "gpt-4o", operation: "chat", channel_id: "ch-eu" },
      rate_card: eurChannelCard,
    };
    const plan = compileRatingPlan({
      rateCards: [cnyExactCard, usdWildcardCard],
      modifiers: [channelOverride],
      fxRates: [],
    });

    expect(resolveNativeSupplierCurrency(plan, "gpt-4o", "chat", "CH-EU")).toBe("EUR");
    expect(resolveNativeSupplierCurrency(plan, "gpt-4o", "chat")).toBe("CNY");
    expect(resolveNativeSupplierCurrency(plan, "other-model", "chat")).toBe("USD");
  });
});
