import type { DeliveryReview, DeliveryWrite } from "./types-reconciliation.ts";

export type ExplanationSource = {
  state: string;
  currency: string;
  heldAtoms: string;
  deliveryWrite: Pick<DeliveryWrite, "write_result" | "original_held_atoms"> | null;
  deliveryReview: Pick<DeliveryReview, "decision"> | null;
  customerDeadlineAt: string | Date | null;
  reconciliationReason: string | null;
};

export function explainBilling(
  hold: ExplanationSource,
  charge: { customerAtoms: string; refundedAtoms: string } | null,
) {
  const charged = charge?.customerAtoms ?? (hold.state === "RELEASED" ? "0" : null);
  const refunded = charge?.refundedAtoms ?? "0";
  const occupied = hold.state === "HELD" || hold.state === "UNKNOWN" || hold.state === "CONFLICT";
  const released =
    BigInt(hold.deliveryWrite?.original_held_atoms ?? hold.heldAtoms) -
    BigInt(occupied ? hold.heldAtoms : (charged ?? hold.heldAtoms));
  return {
    hold_state: hold.state,
    currency: hold.currency,
    reserved_atoms: occupied ? hold.heldAtoms : "0",
    charged_atoms: charged,
    refunded_atoms: refunded,
    net_atoms: charged === null ? null : String(BigInt(charged) - BigInt(refunded)),
    released_atoms: String(released > 0n ? released : 0n),
    customer_deadline_at: hold.customerDeadlineAt,
    delivery:
      hold.deliveryReview && !hold.deliveryReview.decision
        ? "review"
        : (hold.deliveryWrite?.write_result ?? null),
    review_decision: hold.deliveryReview?.decision ?? null,
    reason:
      hold.state !== "UNKNOWN"
        ? null
        : hold.reconciliationReason === "usage_missing" ||
            hold.reconciliationReason === "usage_incomplete"
          ? hold.reconciliationReason
          : "pending_review",
  };
}
