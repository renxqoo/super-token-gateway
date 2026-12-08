import { GatewayError } from "@gateway/contracts";
import { createConsoleDrizzle } from "./db/schema.ts";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import { PAYMENT_CLOCK_SKEW_MS, UNCREDITED_REFUND_PREPARED } from "./point-billing-policy.ts";
import {
  findPointOrder,
  getPointOrder,
  orderNotFound,
  sameRecord,
  type PaymentConfirmation,
  type PointOrder,
  type UncreditedRefund,
} from "./point-purchases.ts";
import type { ConsoleDeps } from "./routes/shared.ts";

export async function prepareUncreditedRefund(
  deps: ConsoleDeps,
  id: string,
  paymentRef: string,
  actor?: AuthUser,
) {
  function assertRefundCandidate(order: PointOrder) {
    if (
      !order.credit_hold_reason ||
      order.credit_hold_reason === "credit_reference_conflict" ||
      order.payment_ref !== paymentRef
    ) {
      throw new GatewayError(
        409,
        "uncredited_refund_conflict",
        "Payment is not held for an uncredited refund",
      );
    }
    if (order.uncredited_refund) {
      throw new GatewayError(
        409,
        "uncredited_refund_already_recorded",
        "Refund has already been recorded",
      );
    }
  }

  const current = await getPointOrder(deps, id);
  assertRefundCandidate(current);
  const authorization = {
    id: current.id,
    payment_ref: paymentRef,
    payment_currency: current.payment_currency,
    payment_minor_digits: current.payment_minor_digits,
    refund_minor: current.payment_minor,
  };
  if (current.credit_hold_reason === UNCREDITED_REFUND_PREPARED) return authorization;

  const account = await deps.sync.admission.ensureBillingAccountSynced(current.billing_account_id);
  return deps.db.begin(async (tx) => {
    const order = await findPointOrder(tx, id, true);
    if (!order) throw orderNotFound();
    assertRefundCandidate(order);
    if (order.credit_hold_reason === UNCREDITED_REFUND_PREPARED) return authorization;

    const result = await deps.gateway.ext.blockPointPurchaseCredit(
      account.gatewayBillingAccountId,
      order.id,
    );
    if (result?.blocked !== true) {
      throw new GatewayError(
        502,
        "gateway_invalid_response",
        "Missing points credit block receipt",
      );
    }
    await tx`UPDATE public.point_orders SET credit_hold_reason = ${UNCREDITED_REFUND_PREPARED} WHERE id = ${id}`;
    await recordAuditLog(createConsoleDrizzle(tx), {
      actor: actor ?? null,
      action: "points.payment.prepare_refund",
      targetType: "point_order",
      targetId: id,
      metadata: { payment_ref: paymentRef },
    });
    return authorization;
  });
}

export async function recordUncreditedRefund(
  deps: ConsoleDeps,
  id: string,
  input: UncreditedRefund,
  actor?: AuthUser,
) {
  return deps.db.begin(async (tx) => {
    await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.provider_ref}, 71464))`;
    const order = await findPointOrder(tx, id, true);
    if (!order) throw orderNotFound();
    const [exception] = await tx<
      {
        receipt: PaymentConfirmation;
        refund_receipt: UncreditedRefund | null;
      }[]
    >`
      SELECT receipt, refund_receipt FROM public.point_payment_exceptions
      WHERE order_id = ${id} AND payment_ref = ${input.payment_ref} FOR UPDATE
    `;
    if (
      !exception &&
      (!order.credit_hold_reason ||
        order.credit_hold_reason === "credit_reference_conflict" ||
        order.payment_ref !== input.payment_ref)
    ) {
      throw new GatewayError(
        409,
        "uncredited_refund_conflict",
        "Payment is not held for an uncredited refund",
      );
    }
    if (
      !exception &&
      !order.uncredited_refund &&
      order.credit_hold_reason !== UNCREDITED_REFUND_PREPARED
    ) {
      throw new GatewayError(
        409,
        "uncredited_refund_not_prepared",
        "Prepare the refund before returning the payment",
      );
    }
    const paid = exception?.receipt ?? order.payment_receipt!;
    if (
      input.payment_currency !== paid.payment_currency ||
      input.refund_minor !== paid.payment_minor ||
      Date.parse(input.refunded_at) < Date.parse(paid.paid_at) ||
      Date.parse(input.refunded_at) > Date.now() + PAYMENT_CLOCK_SKEW_MS
    ) {
      throw new GatewayError(
        409,
        "refund_receipt_mismatch",
        "Returned amount differs from captured payment",
      );
    }
    const saved = exception ? exception.refund_receipt : order.uncredited_refund;
    if (saved) {
      if (sameRecord(saved, input)) return saved;
      throw new GatewayError(
        409,
        "uncredited_refund_conflict",
        "Payment already has a different refund receipt",
      );
    }
    const [used] = await tx`
      SELECT 1 FROM public.point_orders WHERE uncredited_refund->>'provider_ref' = ${input.provider_ref}
      UNION ALL SELECT 1 FROM public.point_payment_exceptions WHERE refund_receipt->>'provider_ref' = ${input.provider_ref}
      UNION ALL SELECT 1 FROM public.point_refunds WHERE provider_ref = ${input.provider_ref}
    `;
    if (used) {
      throw new GatewayError(409, "uncredited_refund_conflict", "Refund receipt already recorded");
    }
    if (exception) {
      await tx`
        UPDATE public.point_payment_exceptions SET refund_receipt = ${input}::jsonb
        WHERE payment_ref = ${input.payment_ref}
      `;
    } else {
      await tx`UPDATE public.point_orders SET uncredited_refund = ${input}::jsonb WHERE id = ${id}`;
    }
    await recordAuditLog(createConsoleDrizzle(tx), {
      actor: actor ?? null,
      action: "points.payment.review_refund",
      targetType: "point_order",
      targetId: id,
      metadata: input,
    });
    return input;
  });
}
