import { expect, test } from "bun:test";
import {
  compileRatingPlan,
  evaluateSnapshotBreakdown,
  evaluateSnapshotAtoms,
  hasCompleteSnapshotUsage,
  resolvePricingSnapshot,
  type RateCard,
} from "../index.ts";

const R = (numerator: string) => ({ numerator, denominator: "1" });

test.each(["CUSTOMER", "SUPPLIER"] as const)(
  "symptom: %s breakdown reports rounded visible output as measured tokens",
  (side) => {
    for (const curve of ["flat", "progressive", "cliff"] as const)
      for (const step of [2, 5, 10]) {
        const card: RateCard = {
          id: "quantized-output",
          side,
          currency: "USD",
          basis: "PROVIDER_USAGE",
          rates: { output_tokens: R("3") },
          reasoning_rate: R("7"),
          ...(curve === "progressive"
            ? {
                progressive: {
                  output_tokens: [
                    { up_to: "4", rate: R("3") },
                    { up_to: null, rate: R("6") },
                  ],
                },
              }
            : curve === "cliff"
              ? {
                  cliff: {
                    driver: ["output_tokens" as const],
                    tiers: [
                      { min_driver: "0", rates: {} },
                      { min_driver: "6", rates: { output_tokens: R("4") } },
                    ],
                  },
                }
              : {}),
          ceilings: { output_tokens: "20" },
          quantizers: { output_tokens: { min_units: "2", step: String(step) } },
        };
        const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
          side,
          currency: "USD",
          model: "test",
          operation: "chat",
          rated_at: "2026-06-15T12:00:00Z",
        });
        for (let output = 1; output <= 13; output++)
          for (let reasoning = 0; reasoning <= output; reasoning++) {
            const billed = Math.ceil(Math.max(2, output) / step) * step;
            const breakdown = evaluateSnapshotBreakdown(snapshot, {
              output_tokens: String(output),
              reasoning_tokens: String(reasoning),
            });
            const visible = breakdown.components.find((c) => c.dimension === "output_tokens");
            expect(BigInt(visible?.raw_quantity ?? 0)).toBe(BigInt(output - reasoning));
            expect(BigInt(visible?.quantized_quantity ?? 0)).toBe(BigInt(billed - reasoning));
            const chargedVisible = billed - reasoning;
            const cost =
              curve === "progressive"
                ? 3 * Math.min(4, chargedVisible) + 6 * Math.max(0, chargedVisible - 4)
                : chargedVisible * (curve === "cliff" && output >= 6 ? 4 : 3);
            expect(breakdown.total_atoms).toBe(BigInt(cost + reasoning * 7));
          }
      }
  },
);

test("symptom: measured visible output above the safe integer range loses precision when billed units are rounded", () => {
  const card: RateCard = {
    id: "exact-visible-output",
    side: "CUSTOMER",
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: { output_tokens: R("1") },
    reasoning_rate: R("7"),
    ceilings: { output_tokens: "9007199254741010" },
    quantizers: { output_tokens: { step: "8" } },
  };
  const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
    side: "CUSTOMER",
    currency: "USD",
    model: "test",
    operation: "chat",
    rated_at: "2026-06-15T12:00:00Z",
  });

  const breakdown = evaluateSnapshotBreakdown(snapshot, {
    output_tokens: "9007199254740999",
    reasoning_tokens: "4",
  });
  expect(
    breakdown.components.find((component) => component.dimension === "output_tokens"),
  ).toMatchObject({
    raw_quantity: "9007199254740995",
    quantized_quantity: "9007199254740996",
  });
  expect(breakdown.total_atoms).toBe(9007199254741024n);
});

test.each(["CUSTOMER", "SUPPLIER"] as const)(
  "symptom: %s rejects known zero output when the reasoning subtotal is omitted",
  (side) => {
    for (const rate of ["1", "7", "18"]) {
      const card: RateCard = {
        id: "zero-output",
        side,
        currency: "USD",
        basis: "PROVIDER_USAGE",
        rates: { input_tokens: R("2"), output_tokens: R("3") },
        reasoning_rate: R(rate),
        ceilings: { input_tokens: "20", output_tokens: "20" },
      };
      const snapshot = resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
        side,
        currency: "USD",
        model: "test",
        operation: "chat",
        rated_at: "2026-06-15T12:00:00Z",
      });
      for (const input of [0, 1, 13]) {
        const usage = { input_tokens: String(input), output_tokens: "0" };
        expect(hasCompleteSnapshotUsage(snapshot, usage)).toBe(true);
        expect(evaluateSnapshotAtoms(snapshot, usage)).toBe(BigInt(2 * input));
        expect(evaluateSnapshotAtoms(snapshot, { ...usage, reasoning_tokens: "0" })).toBe(
          BigInt(2 * input),
        );
        expect(() => evaluateSnapshotAtoms(snapshot, { ...usage, output_tokens: "1" })).toThrow(
          "Upstream omitted usage required by pricing",
        );
      }
    }
  },
);
