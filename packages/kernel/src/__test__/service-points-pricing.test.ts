import { describe, expect, test } from "bun:test";
import {
  compileRatingPlan,
  evaluateSnapshotAtoms,
  resolvePricingSnapshot,
  validateFxRateVersion,
  validatePriceModifier,
  type FxRateVersion,
  type PriceModifier,
  type PricingContext,
  type RateCard,
} from "../index.ts";

const R = (numerator: string, denominator = "1") => ({ numerator, denominator });
const usage = { input_tokens: "13", output_tokens: "5" };
const yuanCard: RateCard = {
  id: "chat-cny",
  side: "CUSTOMER",
  currency: "CNY",
  basis: "PROVIDER_USAGE",
  model: "chat",
  operation: "chat",
  rates: { input_tokens: R("5"), output_tokens: R("11") },
  ceilings: { input_tokens: "512", output_tokens: "8" },
};
const pointsCard: RateCard = {
  ...yuanCard,
  id: "chat-points",
  currency: "POINTS",
  rates: { input_tokens: R("13"), output_tokens: R("17") },
};
const anchor: FxRateVersion = {
  id: "anchor-cny-points",
  base_currency: "CNY",
  quote_currency: "POINTS",
  rate: R("100"),
  effective_from: "2026-01-01T00:00:00Z",
};
const context = (currency: string): PricingContext => ({
  side: "CUSTOMER",
  model: "chat",
  operation: "chat",
  currency,
  rated_at: "2026-12-08T00:00:00Z",
});
const modifier = (id: string, overrides: Partial<PriceModifier>): PriceModifier => ({
  id,
  layer: "PRODUCT",
  kind: "MULTIPLIER",
  stacking: "MULTIPLY",
  priority: 10,
  enabled: true,
  match: { model: "chat" },
  multiplier: R("2"),
  ...overrides,
});

describe("anchor rates", () => {
  test("accept a fiat base with points as the quote unit", () => {
    expect(() => validateFxRateVersion(anchor)).not.toThrow();
  });

  test("reject points as the base unit", () => {
    expect(() =>
      validateFxRateVersion({ ...anchor, base_currency: "POINTS", quote_currency: "CNY" }),
    ).toThrow(/quote unit/);
  });
});

describe("points prices", () => {
  test("derive from the fiat card through the anchor and record the anchor version with hetero-decimal scaling", () => {
    const plan = compileRatingPlan({ rateCards: [yuanCard], fxRates: [anchor] });
    const snapshot = resolvePricingSnapshot(plan, context("POINTS"));
    expect(snapshot.fx_version_id).toBe(anchor.id);
    expect(snapshot.fx_rate).toEqual(R("100"));
    expect(snapshot.atom_fx_rate).toEqual(R("1", "10"));
    expect(evaluateSnapshotAtoms(snapshot, usage)).toBe(12n);
  });

  test("use an explicit points card ahead of the derived price", () => {
    const plan = compileRatingPlan({ rateCards: [yuanCard, pointsCard], fxRates: [anchor] });
    const snapshot = resolvePricingSnapshot(plan, context("POINTS"));
    expect(snapshot.rate_card_id).toBe(pointsCard.id);
    expect(snapshot.fx_version_id).toBeNull();
    expect(evaluateSnapshotAtoms(snapshot, usage)).toBe(254n);
  });

  test("fail without an anchor or explicit points card", () => {
    const plan = compileRatingPlan({ rateCards: [yuanCard] });
    expect(() => resolvePricingSnapshot(plan, context("POINTS"))).toThrow(
      expect.objectContaining({ code: "tariff_unavailable" }),
    );
  });
});

describe("modifier billing unit scope", () => {
  const scoped = modifier("cny-double", { match: { model: "chat", currency: "CNY" } });
  const plan = compileRatingPlan({ rateCards: [yuanCard], fxRates: [anchor], modifiers: [scoped] });

  test("a unit-scoped modifier applies to its own unit", () => {
    expect(evaluateSnapshotAtoms(resolvePricingSnapshot(plan, context("CNY")), usage)).toBe(240n);
  });

  test("a unit-scoped modifier skips other units", () => {
    expect(evaluateSnapshotAtoms(resolvePricingSnapshot(plan, context("POINTS")), usage)).toBe(12n);
  });

  test("an unscoped modifier applies to fiat and derived points prices alike", () => {
    const unscoped = compileRatingPlan({
      rateCards: [yuanCard],
      fxRates: [anchor],
      modifiers: [modifier("double", {})],
    });
    expect(evaluateSnapshotAtoms(resolvePricingSnapshot(unscoped, context("CNY")), usage)).toBe(
      240n,
    );
    expect(evaluateSnapshotAtoms(resolvePricingSnapshot(unscoped, context("POINTS")), usage)).toBe(
      24n,
    );
  });

  test("an exact points card never prices fiat requests", () => {
    const exact = modifier("points-exact", {
      kind: "EXACT_RATE_CARD",
      stacking: "EXCLUSIVE",
      priority: 1,
      match: { side: "CUSTOMER", model: "chat", operation: "chat" },
      rate_card: pointsCard,
    });
    delete exact.multiplier;
    const withExact = compileRatingPlan({
      rateCards: [yuanCard],
      fxRates: [anchor],
      modifiers: [exact],
    });
    const fiat = resolvePricingSnapshot(withExact, context("CNY"));
    expect(fiat.rate_card_id).toBe(yuanCard.id);
    expect(evaluateSnapshotAtoms(fiat, usage)).toBe(120n);
    const points = resolvePricingSnapshot(withExact, context("POINTS"));
    expect(points.rate_card_id).toBe(pointsCard.id);
    expect(evaluateSnapshotAtoms(points, usage)).toBe(254n);
  });

  test("an invalid unit code is rejected", () => {
    expect(() =>
      validatePriceModifier(modifier("bad", { match: { model: "chat", currency: "cny" } })),
    ).toThrow(/match.currency/);
  });
});
