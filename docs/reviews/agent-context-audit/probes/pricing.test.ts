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

function snapshot(
  side: RateCard["side"],
  curve: "flat" | "progressive" | "cliff",
  step: number,
  reasoningRate = "7",
) {
  const card: RateCard = {
    id: "metered",
    side,
    currency: "USD",
    basis: "PROVIDER_USAGE",
    rates: { input_tokens: R("2"), output_tokens: R("3") },
    reasoning_rate: R(reasoningRate),
    ceilings: { input_tokens: "20", output_tokens: "20" },
    quantizers: { output_tokens: { min_units: "2", step: String(step) } },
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
              driver: ["output_tokens"],
              tiers: [
                { min_driver: "0", rates: {} },
                { min_driver: "6", rates: { output_tokens: R("4") } },
              ],
            },
          }
        : {}),
  };
  return resolvePricingSnapshot(compileRatingPlan({ rateCards: [card] }), {
    side,
    currency: "USD",
    model: "test",
    operation: "chat",
    rated_at: "2026-06-15T12:00:00Z",
  });
}

function cases(
  verify: (
    actual: ReturnType<typeof evaluateSnapshotBreakdown>,
    figures: {
      measured: number;
      billed: number;
      atoms: bigint;
    },
  ) => void,
) {
  for (const side of ["CUSTOMER", "SUPPLIER"] as const)
    for (const curve of ["flat", "progressive", "cliff"] as const)
      for (const step of [2, 5, 10]) {
        const rate = snapshot(side, curve, step);
        for (let output = 1; output <= 13; output++)
          for (let reasoning = 0; reasoning <= output; reasoning++) {
            const billed = Math.ceil(Math.max(2, output) / step) * step - reasoning;
            const visibleCost =
              curve === "progressive"
                ? 3 * Math.min(4, billed) + 6 * Math.max(0, billed - 4)
                : billed * (curve === "cliff" && output >= 6 ? 4 : 3);
            verify(
              evaluateSnapshotBreakdown(rate, {
                input_tokens: "3",
                output_tokens: String(output),
                reasoning_tokens: String(reasoning),
              }),
              {
                measured: output - reasoning,
                billed,
                atoms: BigInt(visibleCost + reasoning * 7 + 6),
              },
            );
          }
      }
}

test("measured", () => {
  cases((actual, expected) => {
    const visible = actual.components.find((component) => component.dimension === "output_tokens");
    expect(BigInt(visible?.raw_quantity ?? 0)).toBe(BigInt(expected.measured));
    expect(BigInt(visible?.quantized_quantity ?? 0)).toBe(BigInt(expected.billed));
  });
});

test("charge", () => {
  cases((actual, expected) => expect(actual.total_atoms).toBe(expected.atoms));
});

test("zero", () => {
  for (const side of ["CUSTOMER", "SUPPLIER"] as const)
    for (const input of [0, 1, 13]) {
      const rate = snapshot(side, "flat", 1);
      const usage = { input_tokens: String(input), output_tokens: "0" };
      expect(hasCompleteSnapshotUsage(rate, usage)).toBe(true);
      expect(evaluateSnapshotAtoms(rate, usage)).toBe(
        evaluateSnapshotAtoms(rate, { ...usage, reasoning_tokens: "0" }),
      );
      expect(evaluateSnapshotAtoms(rate, usage)).toBe(BigInt(input * 2));
    }
});

test("missing", () => {
  for (const side of ["CUSTOMER", "SUPPLIER"] as const)
    for (const reasoningRate of ["0", "7"]) {
      const rate = snapshot(side, "flat", 1, reasoningRate);
      const positive = { input_tokens: "3", output_tokens: "2" };
      for (const usage of [positive, { input_tokens: "3", reasoning_tokens: "0" }]) {
        expect(hasCompleteSnapshotUsage(rate, usage)).toBe(false);
        expect(() => evaluateSnapshotAtoms(rate, usage)).toThrow();
      }
      expect(evaluateSnapshotAtoms(rate, { ...positive, reasoning_tokens: "0" })).toBe(12n);
    }
});
