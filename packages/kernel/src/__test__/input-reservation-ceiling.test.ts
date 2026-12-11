import { expect, test } from "bun:test";
import {
  compileRatingPlan,
  quoteReservation,
  quoteSnapshotReservation,
  resolvePricingSnapshot,
  type RateCard,
} from "../index.ts";

test("symptom: prices may not admit known visible input beyond the input ceiling", () => {
  const price: RateCard = {
    id: "input-ceiling",
    side: "SUPPLIER",
    basis: "PROVIDER_USAGE",
    currency: "USD",
    rates: { input_tokens: { numerator: "2", denominator: "1" } },
    ceilings: { input_tokens: "300" },
  };
  const flat = { ...price, provider_id: "fixture" };
  const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [price] }), {
    side: "SUPPLIER",
    currency: "USD",
    model: "input-ceiling",
    operation: "messages",
    rated_at: "2026-12-10T00:00:00Z",
  });
  for (const reserve of [
    (visibleInputTokens: number, wire?: number) =>
      quoteReservation([flat], "USD", { visibleInputTokens, estimatedInputTokens: wire }, 0),
    (visibleInputTokens: number, wire?: number) =>
      quoteSnapshotReservation(snapshot, { visibleInputTokens, estimatedInputTokens: wire }, 0),
  ]) {
    expect(reserve(300).amount_atoms).toBe("600");
    expect(reserve(14, 3135).amount_atoms).toBe("600");
    expect(() => reserve(301)).toThrow();
    expect(() => reserve(429, 3135)).toThrow();
  }
});
