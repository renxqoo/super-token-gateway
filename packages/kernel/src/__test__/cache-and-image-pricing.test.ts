import { expect, test } from "bun:test";
import {
  calculateCompiledCostAtoms,
  compilePricing,
  compileRatingPlan,
  evaluateSnapshotAtoms,
  evaluateSnapshotBreakdown,
  quoteReservation,
  quoteSnapshotReservation,
  resolvePricingSnapshot,
  validateRateCard,
  type RateCard,
} from "../index.ts";

function rate(atoms: number) {
  return { numerator: String(atoms), denominator: "1" };
}

const base: RateCard = {
  id: "base",
  side: "CUSTOMER",
  basis: "PROVIDER_USAGE",
  currency: "USD",
  rates: { input_tokens: rate(1), cache_write_tokens: rate(2), cache_write_12h_tokens: rate(5) },
  ceilings: { input_tokens: "10", cache_write_tokens: "10", cache_write_12h_tokens: "10" },
};

function resolve(card: RateCard, size?: string) {
  return resolvePricingSnapshot(compileRatingPlan({ rateCards: [card], requireCeilings: true }), {
    side: "CUSTOMER",
    model: "model",
    operation: card.operation === "images" ? "images" : "chat",
    currency: "USD",
    rated_at: "2026-06-15T12:00:00Z",
    attrs: size === undefined ? {} : { size },
  });
}

test("12h writes must replace the standard price only for their share of the total", () => {
  const usage = { input_tokens: "1", cache_write_tokens: "10", cache_write_12h_tokens: "3" };
  const standard = { currency: "USD", rates: { cache_write_tokens: rate(2) } };
  expect(calculateCompiledCostAtoms(usage, compilePricing(standard))).toBe(20n);
  expect(calculateCompiledCostAtoms(usage, compilePricing(base))).toBe(30n);
  expect(
    evaluateSnapshotAtoms(resolve(base), { input_tokens: "1", cache_write_tokens: "10" }),
  ).toBe(21n);
  expect(evaluateSnapshotAtoms(resolve(base), usage)).toBe(30n);
});

test("counting 12h writes twice or removing them before tier selection changes the context price", () => {
  const snapshot = resolve({
    ...base,
    cliff: {
      driver: ["input_tokens", "cache_write_tokens"],
      tiers: [
        { min_driver: "0", rates: {} },
        {
          min_driver: "11",
          rates: { cache_write_tokens: rate(4), cache_write_12h_tokens: rate(8) },
        },
      ],
    },
  });
  const writes = { cache_write_tokens: "4", cache_write_12h_tokens: "2" };
  expect(evaluateSnapshotBreakdown(snapshot, { ...writes, input_tokens: "6" })).toMatchObject({
    matched_cliff_tier_index: 0,
    total_atoms: 20n,
  });
  expect(evaluateSnapshotBreakdown(snapshot, { ...writes, input_tokens: "7" })).toMatchObject({
    matched_cliff_tier_index: 1,
    total_atoms: 31n,
  });
});

test.each([
  [2, 5],
  [5, 2],
])(
  "reservation with standard rate %i and 12h rate %i must cover the costliest partition",
  (short, long) => {
    const card = {
      ...base,
      basis: "PROVIDER_USAGE" as const,
      rates: { ...base.rates, cache_write_tokens: rate(short), cache_write_12h_tokens: rate(long) },
    };
    const snapshot = resolve(card);
    const flat = [{ ...card, provider_id: "provider" }];
    for (const [measurement, expected] of [
      [{ estimatedInputTokens: 4 }, "20"],
      [{}, "60"],
    ] as const) {
      expect(quoteSnapshotReservation(snapshot, measurement, 0).amount_atoms).toBe(expected);
      expect(quoteReservation(flat, "USD", measurement, 0).amount_atoms).toBe(expected);
    }
  },
);

test("an independent 12h price, a double-counted cliff or an oversized subset must be rejected", () => {
  expect(() => validateRateCard(base)).not.toThrow();
  expect(() => validateRateCard({ ...base, rates: { cache_write_12h_tokens: rate(5) } })).toThrow(
    /total cache write/,
  );
  expect(() =>
    validateRateCard({ ...base, ceilings: { ...base.ceilings, cache_write_12h_tokens: "11" } }),
  ).toThrow(/ceiling/);
  expect(() =>
    validateRateCard({
      ...base,
      cliff: {
        driver: ["cache_write_tokens", "cache_write_12h_tokens"],
        tiers: [{ min_driver: "0", rates: {} }],
      },
    }),
  ).toThrow(/total write/);
});

test.each([
  [undefined, 36n],
  ["auto", 36n],
  ["1024x1536", 36n],
  ["1537X1024", 60n],
  ["2k", 60n],
  ["3072x768", 60n],
  ["512x3073", 96n],
  ["4K", 96n],
] as const)(
  "two images of size %s must use the longest side for both reservation and settlement",
  (size, expected) => {
    const snapshot = resolve(
      {
        ...base,
        operation: "images",
        rates: { images: rate(18) },
        ceilings: { images: "5" },
        matrix: [
          { match: { image_size_tier: "2K" }, rates: { images: rate(30) } },
          { match: { image_size_tier: "4K" }, rates: { images: rate(48) } },
        ],
      },
      size,
    );
    expect(quoteSnapshotReservation(snapshot, { images: 2 }, 0).amount_atoms).toBe(
      String(expected),
    );
    expect(evaluateSnapshotAtoms(snapshot, { images: "2" })).toBe(expected);
  },
);
