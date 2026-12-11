import { expect, test } from "bun:test";
import {
  compileRatingPlan,
  quoteReservation,
  quoteSnapshotReservation,
  resolvePricingSnapshot,
  type RateCard,
} from "../index.ts";

const R = (numerator: string) => ({ numerator, denominator: "1" });

test("symptom: a shared tool-call limit reserves combinations the request cannot execute", () => {
  const card: RateCard = {
    id: "shared-hosted-tool-limit",
    side: "CUSTOMER",
    basis: "PROVIDER_USAGE",
    currency: "USD",
    rates: { web_search_calls: R("1000"), code_interpreter_sessions: R("2000") },
    ceilings: { web_search_calls: "3", code_interpreter_sessions: "2" },
  };
  const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
    side: "CUSTOMER",
    currency: "USD",
    model: "tools",
    operation: "responses",
    rated_at: "2026-06-15T12:00:00Z",
  });
  const flat = {
    id: card.id,
    provider_id: "local",
    basis: card.basis,
    currency: card.currency,
    rates: card.rates,
    ceilings: card.ceilings,
  };
  for (const [maxTotalToolCalls, amount] of [
    [0, "0"],
    [1, "2000"],
    [2, "4000"],
    [3, "5000"],
    [5, "7000"],
  ] as const) {
    expect(quoteSnapshotReservation(snapshot, { maxTotalToolCalls }, 0).amount_atoms).toBe(amount);
    expect(quoteReservation([flat], "USD", { maxTotalToolCalls }, 0).amount_atoms).toBe(amount);
  }
});
