import { describe, expect, test } from "bun:test";
import {
  allocatedBonusRefundLimit,
  anchorFitsLargestOrder,
  bonusExpiresAt,
  bonusRefundBasis,
  paidPointsAtoms,
  paidPointsValueMinor,
  pointOrderState,
  pointsValueMinor,
  refundPaidPoints,
  refundPointsDelta,
  refundWindowOpen,
  refundablePaymentMinor,
  selectActiveAnchor,
  type PointAnchor,
} from "../point-billing-policy.ts";

const POINT = 10n ** 18n;
const yuanAnchor = { rate_numerator: "100", rate_denominator: "1" };

describe("paid points from the anchor price", () => {
  test.each([
    ["CNY 6.70 at 100 points per yuan", 2, 670n, yuanAnchor, 670n * POINT],
    [
      "USD 9.99 at 723 points per dollar",
      2,
      999n,
      { rate_numerator: "723", rate_denominator: "1" },
      7_222_770_000_000_000_000_000n,
    ],
    [
      "CNY 1.00 at 2/3 point per yuan floors to the atom",
      2,
      100n,
      { rate_numerator: "2", rate_denominator: "3" },
      666_666_666_666_666_666n,
    ],
    [
      "JPY 1,000 with no minor unit at 7/10 point per yen",
      0,
      1000n,
      { rate_numerator: "7", rate_denominator: "10" },
      700n * POINT,
    ],
    [
      "KWD 1.234 with three minor digits at 2,400 points per dinar",
      3,
      1234n,
      { rate_numerator: "2400", rate_denominator: "1" },
      2_961_600_000_000_000_000_000n,
    ],
  ] as const)("%s", (_name, minorDigits, minor, anchor, expected) => {
    expect(paidPointsAtoms(minorDigits, minor, anchor)).toBe(expected);
  });

  test("values points back in minor units of the payment currency and floors", () => {
    expect(pointsValueMinor(2, (5n * POINT) / 2n, yuanAnchor)).toBe(2n);
    expect(pointsValueMinor(2, 0n, yuanAnchor)).toBe(0n);
    expect(
      pointsValueMinor(0, 1399n * POINT, { rate_numerator: "7", rate_denominator: "10" }),
    ).toBe(1998n);
  });
});

describe("active anchor selection", () => {
  const anchor = (id: string, base: string, from: string, to: string | null = null) =>
    ({
      id,
      base_currency: base,
      rate_numerator: "100",
      rate_denominator: "1",
      effective_from: from,
      effective_to: to,
    }) satisfies PointAnchor;
  const now = Date.parse("2026-12-08T12:00:00.000Z");

  test("picks the latest started version of the requested currency", () => {
    const anchors = [
      anchor("old", "CNY", "2026-01-01T00:00:00.000Z"),
      anchor("current", "CNY", "2026-12-01T00:00:00.000Z"),
      anchor("future", "CNY", "2026-12-09T00:00:00.000Z"),
      anchor("usd", "USD", "2026-12-08T00:00:00.000Z"),
    ];
    expect(selectActiveAnchor(anchors, "CNY", now)?.id).toBe("current");
  });

  test("ignores versions that ended at or before the rating time", () => {
    const anchors = [
      anchor("open", "CNY", "2026-01-01T00:00:00.000Z"),
      anchor("ended", "CNY", "2026-12-01T00:00:00.000Z", "2026-12-08T12:00:00.000Z"),
    ];
    expect(selectActiveAnchor(anchors, "CNY", now)?.id).toBe("open");
  });

  test("returns null when the currency has no started anchor", () => {
    expect(
      selectActiveAnchor([anchor("future", "USD", "2026-12-09T00:00:00.000Z")], "USD", now),
    ).toBeNull();
  });
});

describe("order state", () => {
  const expiresAt = new Date("2026-12-08T12:15:00.000Z");
  const base = {
    credited_at: null,
    uncredited_refund: null,
    credit_hold_reason: null,
    paid_at: null,
    expires_at: expiresAt,
  };
  const paidAt = new Date("2026-12-08T12:05:00.000Z");

  test.each([
    ["unpaid before the quote expires", base, expiresAt.getTime() - 1, "PENDING"],
    ["unpaid at the quote expiry", base, expiresAt.getTime(), "EXPIRED"],
    ["paid but not credited", { ...base, paid_at: paidAt }, expiresAt.getTime() + 1, "PAID"],
    [
      "held for review",
      { ...base, paid_at: paidAt, credit_hold_reason: "wallet_balance_limit_exceeded" },
      0,
      "PAYMENT_REVIEW",
    ],
    [
      "held and returned to the payer",
      {
        ...base,
        paid_at: paidAt,
        credit_hold_reason: "wallet_balance_limit_exceeded",
        uncredited_refund: {},
      },
      0,
      "REFUNDED",
    ],
    ["credited", { ...base, paid_at: paidAt, credited_at: paidAt }, 0, "CREDITED"],
  ] as const)("%s", (_name, order, now, expected) => {
    expect(pointOrderState(order, now)).toBe(expected);
  });
});

describe("refund rules", () => {
  test("the refund window closes exactly seven days after payment", () => {
    const paidAt = new Date("2026-12-01T00:00:00.000Z");
    const closes = Date.parse("2026-12-08T00:00:00.000Z");
    expect(refundWindowOpen(paidAt, closes - 1)).toBe(true);
    expect(refundWindowOpen(paidAt, closes)).toBe(false);
  });

  test("refundable amount floors remaining paid points at the order unit price", () => {
    expect(
      paidPointsValueMinor({
        paymentMinor: 999n,
        paidPointsAtoms: 7_222_770_000_000_000_000_000n,
        atoms: 1000n * POINT,
      }),
    ).toBe(138n);
    expect(paidPointsValueMinor({ paymentMinor: 999n, paidPointsAtoms: POINT, atoms: 0n })).toBe(
      0n,
    );
  });

  test("a partial refund locks proportional paid points rounded up to the atom", () => {
    expect(
      refundPaidPoints({
        paymentMinor: 670n,
        paidPointsAtoms: 100_500_000_000_000_000_000n,
        refundMinor: 134n,
      }),
    ).toBe(20_100_000_000_000_000_000n);
    expect(
      refundPaidPoints({ paymentMinor: 300n, paidPointsAtoms: 100n * POINT, refundMinor: 1n }),
    ).toBe(333_333_333_333_333_334n);
  });

  test("refunding the whole refundable amount never needs more paid points than remain", () => {
    const remaining = 33_333_333_333_333_333_334n;
    const order = { paymentMinor: 300n, paidPointsAtoms: 100n * POINT };
    const refundMinor = paidPointsValueMinor({ ...order, atoms: remaining });
    expect(refundMinor).toBe(100n);
    expect(refundPaidPoints({ ...order, refundMinor })).toBe(remaining);
  });

  test("property: refundable quotes and proportional debits are exact integer inverses", () => {
    for (const paymentMinor of [1n, 3n, 17n, 999n, 10n ** 12n]) {
      for (const paidPointsAtoms of [1n, 2n, 31n, 100n * POINT, 10n ** 38n - 1n]) {
        for (const atoms of [0n, 1n, paidPointsAtoms / 3n, paidPointsAtoms - 1n, paidPointsAtoms]) {
          const value = { paymentMinor, paidPointsAtoms, atoms };
          const availableMinor = paidPointsValueMinor(value);
          const label = JSON.stringify(value, (_key, value) =>
            typeof value === "bigint" ? String(value) : value,
          );
          expect(availableMinor * paidPointsAtoms, label).toBeLessThanOrEqual(atoms * paymentMinor);
          expect((availableMinor + 1n) * paidPointsAtoms, label).toBeGreaterThan(
            atoms * paymentMinor,
          );
          const debit = (refundMinor: bigint) => refundPaidPoints({ ...value, refundMinor });
          expect(debit(availableMinor), label).toBeLessThanOrEqual(atoms);
          expect(debit(availableMinor + 1n), label).toBeGreaterThan(atoms);
        }
      }
    }
  });

  test("property: multiple settled refunds leave enough cash for recognized usage", () => {
    for (let paidPointsAtoms = 1n; paidPointsAtoms <= 18n; paidPointsAtoms++) {
      for (let paymentMinor = 1n; paymentMinor <= 12n; paymentMinor++) {
        const quote = { paidPointsAtoms, paymentMinor };
        for (let first = 0n; first <= paymentMinor; first++) {
          for (let second = 0n; second + first <= paymentMinor; second++) {
            const debited = refundPointsDelta({
              ...quote,
              refundedMinor: 0n,
              refundMinor: first,
              debitedAtoms: 0n,
            });
            const next = refundPointsDelta({
              ...quote,
              refundedMinor: first,
              refundMinor: second,
              debitedAtoms: debited,
            });
            const expectedDebit = (first + second) * paidPointsAtoms;
            const label = `${paidPointsAtoms}/${paymentMinor}/${first}/${second}`;
            expect((debited + next) * paymentMinor, label).toBeGreaterThanOrEqual(expectedDebit);
            expect((debited + next - 1n) * paymentMinor, label).toBeLessThan(expectedDebit);
            const remaining = paidPointsAtoms - debited - next;
            const recognized = paidPointsValueMinor({ ...quote, atoms: remaining });
            expect(first + second + recognized, label).toBeLessThanOrEqual(paymentMinor);
          }
        }
      }
    }
  });

  test("property: a quote accounts for historical round-up and admits exactly the cash backed by paid atoms", () => {
    for (const paymentMinor of [3n, 7n, 10n ** 12n]) {
      for (const paidPointsAtoms of [1n, 2n, 31n, 10n ** 38n - 1n]) {
        for (const refundedMinor of [0n, 1n, paymentMinor - 1n, paymentMinor]) {
          for (const debitedAtoms of [1n, paidPointsAtoms]) {
            if (debitedAtoms * paymentMinor < refundedMinor * paidPointsAtoms) continue;
            for (const availableAtoms of [
              0n,
              (paidPointsAtoms - debitedAtoms) / 2n,
              paidPointsAtoms - debitedAtoms,
            ]) {
              const state = {
                paymentMinor,
                paidPointsAtoms,
                refundedMinor,
                debitedAtoms,
                availableAtoms,
              };
              const quoted = refundablePaymentMinor(state);
              const backed = (debitedAtoms + availableAtoms) * paymentMinor;
              const label = `${paymentMinor}/${paidPointsAtoms}/${refundedMinor}/${debitedAtoms}/${availableAtoms}`;
              expect(quoted, label).toBeGreaterThanOrEqual(0n);
              expect(quoted + refundedMinor, label).toBeLessThanOrEqual(paymentMinor);
              expect((quoted + refundedMinor) * paidPointsAtoms, label).toBeLessThanOrEqual(backed);
              if (quoted + refundedMinor < paymentMinor) {
                expect((quoted + refundedMinor + 1n) * paidPointsAtoms, label).toBeGreaterThan(
                  backed,
                );
                expect(
                  refundPointsDelta({ ...state, refundMinor: quoted + 1n }),
                  label,
                ).toBeGreaterThan(availableAtoms);
              }
              expect(
                refundPointsDelta({ ...state, refundMinor: quoted }),
                label,
              ).toBeLessThanOrEqual(availableAtoms);
            }
          }
        }
      }
    }
  });

  test("property: allocatedBonusRefundLimit matches exact execution admissibility when bonus is allocated", () => {
    for (const paymentMinor of [1n, 3n, 7n, 1000n]) {
      for (const bonusAtoms of [1n, 5n, 1800n]) {
        for (const refundedMinor of [0n, 1n, paymentMinor / 2n, paymentMinor]) {
          if (refundedMinor > paymentMinor) continue;
          const priorTarget = refundPaidPoints({
            paymentMinor,
            paidPointsAtoms: bonusAtoms,
            refundMinor: refundedMinor,
          });
          for (const priorDebit of [priorTarget, priorTarget + 1n]) {
            if (priorDebit > bonusAtoms) continue;
            const basis = bonusRefundBasis(
              { payment_minor: paymentMinor.toString(), bonus_points_atoms: bonusAtoms.toString() },
              {
                refunded_minor: refundedMinor.toString(),
                refunded_bonus_atoms: priorDebit.toString(),
              },
            );
            const remaining = bonusAtoms - priorDebit;
            for (const unallocated of [0n, remaining / 3n, remaining]) {
              const allocated = remaining - unallocated;
              if (allocated === 0n) {
                expect(
                  allocatedBonusRefundLimit(basis, {
                    expired: false,
                    available_atoms: unallocated.toString(),
                    allocated_available_atoms: "0",
                    allocated_reserved_atoms: "0",
                  }),
                ).toBeNull();
                continue;
              }
              const limit = allocatedBonusRefundLimit(basis, {
                expired: false,
                available_atoms: unallocated.toString(),
                allocated_available_atoms: allocated.toString(),
                allocated_reserved_atoms: "0",
              })!;
              const label = `${paymentMinor}/${bonusAtoms}/${refundedMinor}/${priorDebit}/${unallocated}`;
              expect(limit, label).toBeGreaterThanOrEqual(0n);
              expect(limit, label).toBeLessThanOrEqual(paymentMinor - refundedMinor);
              expect(
                refundPointsDelta({ ...basis, refundMinor: limit }),
                label,
              ).toBeLessThanOrEqual(unallocated);
              if (limit < paymentMinor - refundedMinor) {
                expect(
                  refundPointsDelta({ ...basis, refundMinor: limit + 1n }),
                  label,
                ).toBeGreaterThan(unallocated);
              }
            }
          }
        }
      }
    }
  });
});

test("bonus points expire the configured number of days after payment", () => {
  const paidAt = new Date("2026-12-01T10:00:00.000Z");
  expect(bonusExpiresAt(paidAt, 30)?.toISOString()).toBe("2026-12-31T10:00:00.000Z");
  expect(bonusExpiresAt(paidAt, null)).toBeNull();
});

describe("anchor rates that keep the largest order within numeric(38)", () => {
  test.each([
    ["9,999,999,999 points per yuan", 2, "9999999999", "1", true],
    ["10,000,000,000 points per yuan", 2, "10000000000", "1", false],
    ["a fraction just below 10^10", 2, "99999999999", "10", true],
    ["a fraction equal to 10^10", 2, "100000000000", "10", false],
    ["99,999,999 points per yen", 0, "99999999", "1", true],
    ["100,000,000 points per yen", 0, "100000000", "1", false],
  ])("%s fits: %p", (_, minorDigits, numerator, denominator, fits) => {
    expect(
      anchorFitsLargestOrder(minorDigits, {
        rate_numerator: numerator,
        rate_denominator: denominator,
      }),
    ).toBe(fits);
  });
});
