import {
  AMOUNT_DECIMALS,
  POINTS_BONUS_REFUND_REFERENCE_PREFIX,
  POINTS_ORDER_REFERENCE_PREFIX,
  POINTS_REFUND_REFERENCE_PREFIX,
} from "@gateway/kernel";

export const MAX_PAYMENT_MINOR = 1_000_000_000_000n;
const ATOMS_STORAGE_LIMIT = 10n ** 38n;
export const POINT_REFUND_WINDOW_MS = 7 * 24 * 60 * 60_000;
export const PAYMENT_CLOCK_SKEW_MS = 5 * 60_000;
export const UNCREDITED_REFUND_PREPARED = "uncredited_refund_prepared";
const DAY_MS = 24 * 60 * 60_000;

export type PointAnchor = {
  cancelled_at?: string;
  id: string;
  base_currency: string;
  rate_numerator: string;
  rate_denominator: string;
  effective_from: string;
  effective_to: string | null;
};

export function selectActiveAnchor(
  anchors: readonly PointAnchor[],
  baseCurrency: string,
  nowMs: number,
): PointAnchor | null {
  let best: PointAnchor | null = null;
  for (const anchor of anchors) {
    if (anchor.cancelled_at || anchor.base_currency !== baseCurrency) continue;
    const from = Date.parse(anchor.effective_from);
    if (from > nowMs) continue;
    if (anchor.effective_to !== null && Date.parse(anchor.effective_to) <= nowMs) continue;
    if (!best || from > Date.parse(best.effective_from)) best = anchor;
  }
  return best;
}

function minorScale(minorDigits: number) {
  return 10n ** BigInt(AMOUNT_DECIMALS - minorDigits);
}

export function paidPointsAtoms(
  minorDigits: number,
  paymentMinor: bigint,
  anchor: Pick<PointAnchor, "rate_numerator" | "rate_denominator">,
): bigint {
  const scale = minorScale(minorDigits);
  return (paymentMinor * scale * BigInt(anchor.rate_numerator)) / BigInt(anchor.rate_denominator);
}

export function anchorFitsLargestOrder(
  minorDigits: number,
  anchor: Pick<PointAnchor, "rate_numerator" | "rate_denominator">,
): boolean {
  return paidPointsAtoms(minorDigits, MAX_PAYMENT_MINOR, anchor) < ATOMS_STORAGE_LIMIT;
}

export function anchorFitsOffer(
  minorDigits: number,
  minimumMinor: bigint,
  maximumMinor: bigint,
  anchor: Pick<PointAnchor, "rate_numerator" | "rate_denominator">,
  bonusAtoms: bigint,
): boolean {
  return (
    paidPointsAtoms(minorDigits, minimumMinor, anchor) > 0n &&
    paidPointsAtoms(minorDigits, maximumMinor, anchor) + bonusAtoms < ATOMS_STORAGE_LIMIT
  );
}

export function pointsValueMinor(
  minorDigits: number,
  pointsAtoms: bigint,
  anchor: Pick<PointAnchor, "rate_numerator" | "rate_denominator">,
): bigint {
  if (pointsAtoms <= 0n) return 0n;
  const scale = minorScale(minorDigits);
  return (pointsAtoms * BigInt(anchor.rate_denominator)) / (BigInt(anchor.rate_numerator) * scale);
}

export function bonusExpiresAt(paidAt: Date, validDays: number | null): Date | null {
  return validDays === null ? null : new Date(paidAt.getTime() + validDays * DAY_MS);
}

export type PointOrderState =
  "PENDING" | "EXPIRED" | "PAID" | "CREDITED" | "PAYMENT_REVIEW" | "REFUNDED";

export function pointOrderState(
  order: {
    credited_at: Date | null;
    uncredited_refund: unknown;
    credit_hold_reason: string | null;
    paid_at: Date | null;
    expires_at: Date;
  },
  nowMs: number,
): PointOrderState {
  if (order.credited_at) return "CREDITED";
  if (order.uncredited_refund) return "REFUNDED";
  if (order.credit_hold_reason) return "PAYMENT_REVIEW";
  if (order.paid_at) return "PAID";
  return order.expires_at.getTime() <= nowMs ? "EXPIRED" : "PENDING";
}

export function refundWindowOpen(paidAt: Date, nowMs: number): boolean {
  return nowMs < paidAt.getTime() + POINT_REFUND_WINDOW_MS;
}

export function paidPointsValueMinor(input: {
  paymentMinor: bigint;
  paidPointsAtoms: bigint;
  atoms: bigint;
}): bigint {
  if (input.atoms <= 0n) return 0n;
  return (input.atoms * input.paymentMinor) / input.paidPointsAtoms;
}

export function refundPaidPoints(input: {
  paymentMinor: bigint;
  paidPointsAtoms: bigint;
  refundMinor: bigint;
}): bigint {
  return ceilDiv(input.paidPointsAtoms * input.refundMinor, input.paymentMinor);
}

type PointRefundBasis = {
  paymentMinor: bigint;
  paidPointsAtoms: bigint;
  refundedMinor: bigint;
  debitedAtoms: bigint;
};

export function refundPointsDelta(input: PointRefundBasis & { refundMinor: bigint }): bigint {
  const difference =
    refundPaidPoints({
      ...input,
      refundMinor: input.refundedMinor + input.refundMinor,
    }) - input.debitedAtoms;
  return difference > 0n ? difference : 0n;
}

export function refundablePaymentMinor(
  input: PointRefundBasis & { availableAtoms: bigint },
): bigint {
  const coveredMinor = paidPointsValueMinor({
    ...input,
    atoms: input.debitedAtoms + input.availableAtoms,
  });
  const total = coveredMinor < input.paymentMinor ? coveredMinor : input.paymentMinor;
  return total > input.refundedMinor ? total - input.refundedMinor : 0n;
}

export function bonusRefundBasis(
  order: { payment_minor: string; bonus_points_atoms: string },
  totals: { refunded_minor: string; refunded_bonus_atoms: string },
): PointRefundBasis {
  const paymentMinor = BigInt(order.payment_minor);
  const paidPointsAtoms = BigInt(order.bonus_points_atoms);
  const refundedMinor = BigInt(totals.refunded_minor);
  const priorTarget = refundPaidPoints({
    paymentMinor,
    paidPointsAtoms,
    refundMinor: refundedMinor,
  });
  const priorDebit = BigInt(totals.refunded_bonus_atoms);
  return {
    paymentMinor,
    paidPointsAtoms,
    refundedMinor,
    debitedAtoms: priorTarget > priorDebit ? priorTarget : priorDebit,
  };
}

export function allocatedBonusRefundLimit(
  basis: PointRefundBasis,
  lot:
    | {
        expired: boolean;
        available_atoms: string;
        allocated_available_atoms?: string;
        allocated_reserved_atoms?: string;
      }
    | undefined,
): bigint | null {
  if (!lot || lot.expired || basis.paidPointsAtoms === 0n) return null;
  const allocated =
    BigInt(lot.allocated_available_atoms ?? "0") + BigInt(lot.allocated_reserved_atoms ?? "0");
  return allocated > 0n
    ? refundablePaymentMinor({ ...basis, availableAtoms: BigInt(lot.available_atoms) })
    : null;
}

function ceilDiv(numerator: bigint, denominator: bigint): bigint {
  return (numerator + denominator - 1n) / denominator;
}

export function refundBlockedByBonus(order: {
  bonus_credit_error: string | null;
  bonus_credit_attempt_ids: readonly string[];
}): boolean {
  return (
    order.bonus_credit_attempt_ids.length > 0 ||
    (order.bonus_credit_error !== null && order.bonus_credit_error !== "credit_reference_conflict")
  );
}

export const pointPurchaseReference = POINTS_ORDER_REFERENCE_PREFIX;
export const pointBonusReference = "points-bonus:";
export const pointRefundReference = POINTS_REFUND_REFERENCE_PREFIX;
export const pointBonusRefundReference = POINTS_BONUS_REFUND_REFERENCE_PREFIX;

const reservedReferences = [
  pointPurchaseReference,
  pointBonusReference,
  pointRefundReference,
  pointBonusRefundReference,
];

export function isReservedPointsReference(externalRef: string) {
  return reservedReferences.some(
    (prefix) => externalRef.startsWith(prefix) || externalRef.startsWith(`restore:${prefix}`),
  );
}
