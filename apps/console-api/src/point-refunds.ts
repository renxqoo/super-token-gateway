import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import { createConsoleDrizzle } from "./db/schema.ts";
import {
  PAYMENT_CLOCK_SKEW_MS,
  pointBonusRefundReference,
  pointRefundReference,
  refundBlockedByBonus,
  refundPaidPoints,
  refundPointsDelta,
  refundWindowOpen,
  refundablePaymentMinor,
} from "./point-billing-policy.ts";
import {
  findPointOrder,
  getPointOrder,
  orderNotFound,
  pointRefundTotalsColumns,
  type PointOrder,
  type PointRefundTotals,
} from "./point-purchases.ts";
import { extractPgErrno, type ConsoleDeps } from "./routes/shared.ts";

type PointRefundState = "DEBITING" | "READY" | "REFUNDED" | "RESTORING" | "CANCELED" | "REJECTED";

export type PointRefund = {
  id: string;
  order_id: string;
  refund_minor: string;
  points_atoms: string;
  bonus_points_atoms: string | null;
  state: PointRefundState;
  provider_ref: string | null;
  refunded_at?: string | null;
  created_at: Date;
};

type PointRefundRecord = PointRefund & { bonus_debit_limit_atoms: string };

export type RefundOutcome =
  | { action: "CANCEL"; provider_ref: string }
  | {
      action: "REFUND";
      provider_ref: string;
      payment_currency: string;
      refund_minor: string;
      refunded_at: string;
    };

function refundColumns(sql: SQL) {
  return sql`id, order_id, refund_minor::text, points_atoms::text, bonus_points_atoms::text,
    state, provider_ref, created_at, provider_result->>'refunded_at' AS refunded_at`;
}

function refundRecordColumns(sql: SQL) {
  return sql`${refundColumns(sql)}, bonus_debit_limit_atoms::text`;
}

function refundView(refund: PointRefund): PointRefund {
  return {
    id: refund.id,
    order_id: refund.order_id,
    refund_minor: refund.refund_minor,
    points_atoms: refund.points_atoms,
    bonus_points_atoms: refund.bonus_points_atoms,
    state: refund.state,
    provider_ref: refund.provider_ref,
    created_at: refund.created_at,
    ...(refund.refunded_at && { refunded_at: refund.refunded_at }),
  };
}

const refundConflict = (message: string) => new GatewayError(409, "refund_conflict", message);

export function listPointRefunds(deps: ConsoleDeps, orderId: string) {
  return deps.db<PointRefund[]>`
    SELECT ${refundColumns(deps.db)} FROM public.point_refunds
    WHERE order_id = ${orderId} ORDER BY created_at, id
  `;
}

async function getPointRefund(sql: SQL, id: string) {
  const [row] = await sql<PointRefundRecord[]>`
    SELECT ${refundRecordColumns(sql)} FROM public.point_refunds WHERE id = ${id}
  `;
  return row ?? null;
}

function retryable(error: unknown) {
  return (
    error instanceof GatewayError &&
    (error.status >= 500 || error.status === 429 || error.code === "active_wallet_leases")
  );
}

async function debitRefundPoints(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  refund: PointRefundRecord,
  order: PointOrder,
) {
  try {
    if (refund.points_atoms !== "0") {
      const debit = await deps.gateway.adjustWallet(gatewayAccountId, {
        currency: SERVICE_POINTS,
        external_ref: pointRefundReference + refund.id,
        delta_atoms: `-${refund.points_atoms}`,
        lot_kind: "CASH",
        target_lot_id: order.lot_id!,
        point_refund_debit: true,
        reason: "Reserve points for purchase refund",
      });
      if (debit?.funded_atoms === "0" && debit.delta_atoms === "0") {
        return { state: "REJECTED", bonusAtoms: null };
      }
      if (
        debit?.funded_atoms !== refund.points_atoms ||
        debit.delta_atoms !== `-${refund.points_atoms}`
      ) {
        throw new GatewayError(
          502,
          "gateway_invalid_response",
          "Missing paid points debit receipt",
        );
      }
    }

    if (!order.bonus_lot_id || refund.bonus_debit_limit_atoms === "0") {
      return { state: "READY", bonusAtoms: "0" };
    }
    let bonus: Record<string, unknown> | undefined;
    try {
      bonus = await deps.gateway.adjustWallet(gatewayAccountId, {
        currency: SERVICE_POINTS,
        external_ref: pointBonusRefundReference + refund.id,
        delta_atoms: `-${refund.bonus_debit_limit_atoms}`,
        lot_kind: "GRANT",
        target_lot_id: order.bonus_lot_id,
        point_refund_debit: true,
        reason: "Claw back purchase bonus for refund",
      });
    } catch (error) {
      if (error instanceof GatewayError && error.code === "enterprise_bonus_allocated") {
        if (refund.points_atoms !== "0") {
          const ref = pointRefundReference + refund.id;
          const restored = await deps.gateway.adjustWallet(gatewayAccountId, {
            currency: SERVICE_POINTS,
            external_ref: `restore:${ref}`,
            delta_atoms: refund.points_atoms,
            lot_kind: "CASH",
            target_lot_id: order.lot_id!,
            reverse_adjustment_ref: ref,
            reason: "Restore points after bonus allocation conflict",
          });
          if (
            restored?.funded_atoms !== refund.points_atoms ||
            restored.delta_atoms !== refund.points_atoms
          ) {
            throw new GatewayError(
              502,
              "gateway_invalid_response",
              "Missing points restoration receipt",
            );
          }
        }
        return { state: "REJECTED", bonusAtoms: null };
      }
      throw error;
    }
    if (
      typeof bonus?.funded_atoms !== "string" ||
      !/^(0|[1-9][0-9]{0,37})$/.test(bonus.funded_atoms) ||
      BigInt(bonus.funded_atoms) > BigInt(refund.bonus_debit_limit_atoms) ||
      bonus.delta_atoms !== (-BigInt(bonus.funded_atoms)).toString()
    ) {
      throw new GatewayError(502, "gateway_invalid_response", "Missing bonus debit receipt");
    }
    return { state: "READY", bonusAtoms: bonus.funded_atoms };
  } catch (error) {
    if (retryable(error)) return null;
    throw error;
  }
}

async function restoreRefundPoints(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  refund: PointRefund,
  order: PointOrder,
): Promise<PointRefundState | null> {
  const restores = [
    {
      ref: pointRefundReference + refund.id,
      atoms: refund.points_atoms,
      kind: "CASH" as const,
      lot: order.lot_id!,
    },
    ...(order.bonus_lot_id && BigInt(refund.bonus_points_atoms ?? "0") > 0n
      ? [
          {
            ref: pointBonusRefundReference + refund.id,
            atoms: refund.bonus_points_atoms!,
            kind: "GRANT" as const,
            lot: order.bonus_lot_id,
          },
        ]
      : []),
  ];
  for (const restore of restores) {
    if (restore.atoms === "0") continue;
    try {
      const result = await deps.gateway.adjustWallet(gatewayAccountId, {
        currency: SERVICE_POINTS,
        external_ref: `restore:${restore.ref}`,
        delta_atoms: restore.atoms,
        lot_kind: restore.kind,
        target_lot_id: restore.lot,
        reverse_adjustment_ref: restore.ref,
        reason: "Restore points from canceled purchase refund",
      });
      if (result?.funded_atoms !== restore.atoms || result.delta_atoms !== restore.atoms) {
        throw new GatewayError(
          502,
          "gateway_invalid_response",
          "Missing points restoration receipt",
        );
      }
    } catch (error) {
      if (retryable(error)) return null;
      throw error;
    }
  }
  return "CANCELED";
}

async function applyPointRefund(deps: ConsoleDeps, refund: PointRefundRecord, order: PointOrder) {
  if (refund.state !== "DEBITING" && refund.state !== "RESTORING") return refundView(refund);
  if (!order.lot_id) {
    throw new GatewayError(409, "points_not_credited", "Order points have not been credited");
  }
  const account = await deps.sync.admission.ensureBillingAccountSynced(order.billing_account_id);
  if (refund.state === "DEBITING") {
    const debit = await debitRefundPoints(deps, account.gatewayBillingAccountId, refund, order);
    if (debit) {
      await deps.db`
        UPDATE public.point_refunds SET state = ${debit.state}, bonus_points_atoms = ${debit.bonusAtoms}
        WHERE id = ${refund.id} AND state = 'DEBITING'
      `;
    }
  } else if (await restoreRefundPoints(deps, account.gatewayBillingAccountId, refund, order)) {
    await deps.db`
      UPDATE public.point_refunds SET state = 'CANCELED'
      WHERE id = ${refund.id} AND state = 'RESTORING'
    `;
  }
  return refundView((await getPointRefund(deps.db, refund.id))!);
}

async function finalizePointRefund(deps: ConsoleDeps, refund: PointRefund, order: PointOrder) {
  const account = await deps.sync.admission.ensureBillingAccountSynced(order.billing_account_id);
  const result = await deps.gateway.ext.finalizePointRefund(
    account.gatewayBillingAccountId,
    refund.id,
  );
  if (result?.finalized !== true) {
    throw new GatewayError(502, "gateway_invalid_response", "Missing refund finalization receipt");
  }
  await deps.db`UPDATE public.point_refunds SET finalize_pending = false WHERE id = ${refund.id} AND finalize_pending`;
}

export async function beginPointRefund(
  deps: ConsoleDeps,
  orderId: string,
  input: { id: string; refund_minor: string },
  actor?: AuthUser,
) {
  const validateReplay = (refund: PointRefundRecord) => {
    if (refund.order_id !== orderId || refund.refund_minor !== input.refund_minor) {
      throw refundConflict("Refund reference is already used");
    }
    return refund;
  };
  const replay = await getPointRefund(deps.db, input.id);
  if (replay)
    return applyPointRefund(deps, validateReplay(replay), await getPointOrder(deps, orderId));
  const { refund, order } = await deps.db
    .begin(async (tx) => {
      const order = await findPointOrder(tx, orderId, true);
      if (!order) throw orderNotFound();
      const current = await getPointRefund(tx, input.id);
      if (current) return { refund: validateReplay(current), order };
      if (!order.lot_id || !order.paid_at) {
        throw new GatewayError(409, "points_not_credited", "Order points have not been credited");
      }
      if (!refundWindowOpen(order.paid_at, Date.now())) {
        throw new GatewayError(409, "refund_window_closed", "The refund window has closed");
      }
      if (refundBlockedByBonus(order)) {
        throw new GatewayError(
          409,
          "bonus_credit_pending",
          "Retry the bonus points before refunding this order",
        );
      }
      const [totals] = await tx<PointRefundTotals[]>`
        SELECT ${pointRefundTotalsColumns(tx)} FROM public.point_refunds WHERE order_id = ${orderId}
      `;
      if (totals!.refund_in_progress) {
        throw new GatewayError(409, "refund_in_progress", "Another refund is in progress");
      }
      const paymentMinor = BigInt(order.payment_minor);
      const refundedMinor = BigInt(totals!.refunded_minor);
      const refundMinor = BigInt(input.refund_minor);
      const paid = {
        paymentMinor,
        refundedMinor,
        paidPointsAtoms: BigInt(order.points_atoms),
        debitedAtoms: BigInt(totals!.refunded_points_atoms),
      };
      const lotIds = order.bonus_lot_id ? [order.lot_id, order.bonus_lot_id] : [order.lot_id];
      const queriedLots = await deps.gateway.ext.queryWalletLots(lotIds);
      const lot = queriedLots.get(order.lot_id);
      if (
        !lot ||
        lot.expired ||
        refundMinor >
          refundablePaymentMinor({
            ...paid,
            availableAtoms: BigInt(lot.available_atoms) + BigInt(lot.reserved_atoms),
          })
      ) {
        throw new GatewayError(
          409,
          "refund_amount_exceeded",
          "Refund exceeds the refundable amount of the order",
        );
      }
      const points = refundPointsDelta({ ...paid, refundMinor });
      const bonusPointsAtoms = order.bonus_lot_id ? BigInt(order.bonus_points_atoms) : 0n;
      const priorBonusTarget = refundPaidPoints({
        paymentMinor,
        paidPointsAtoms: bonusPointsAtoms,
        refundMinor: refundedMinor,
      });
      const priorBonusDebit = BigInt(totals!.refunded_bonus_atoms);
      const bonusLimit = refundPointsDelta({
        paymentMinor,
        paidPointsAtoms: bonusPointsAtoms,
        refundedMinor,
        refundMinor,
        debitedAtoms: priorBonusTarget > priorBonusDebit ? priorBonusTarget : priorBonusDebit,
      });
      if (order.bonus_lot_id && bonusLimit > 0n) {
        const bonusLot = queriedLots.get(order.bonus_lot_id);
        const allocatedBonus = bonusLot
          ? BigInt(bonusLot.allocated_available_atoms ?? "0") +
            BigInt(bonusLot.allocated_reserved_atoms ?? "0")
          : 0n;
        if (
          bonusLot &&
          !bonusLot.expired &&
          allocatedBonus > 0n &&
          bonusLimit > BigInt(bonusLot.available_atoms)
        ) {
          throw new GatewayError(
            409,
            "enterprise_bonus_allocated",
            "Revoke unspent allocated bonus points from enterprise members before refunding",
          );
        }
      }
      const [created] = await tx<PointRefundRecord[]>`
        INSERT INTO public.point_refunds (id, order_id, refund_minor, points_atoms,
          bonus_debit_limit_atoms, state, next_retry_at)
        VALUES (${input.id}, ${orderId}, ${input.refund_minor}::bigint, ${points.toString()}::numeric,
          ${bonusLimit.toString()}::numeric, 'DEBITING', clock_timestamp() + interval '1 minute')
        RETURNING ${refundRecordColumns(tx)}
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor: actor ?? null,
        action: "points.refund.begin",
        targetType: "point_order",
        targetId: orderId,
        metadata: { refund_id: input.id, refund_minor: input.refund_minor },
      });
      return { refund: created!, order };
    })
    .catch((error) => {
      if (extractPgErrno(error) === "23505")
        throw refundConflict("Refund reference is already used");
      throw error;
    });
  return applyPointRefund(deps, refund, order);
}

export async function resolvePointRefund(
  deps: ConsoleDeps,
  orderId: string,
  refundId: string,
  input: RefundOutcome,
  actor?: AuthUser,
) {
  const outcome = input.action === "REFUND" ? "REFUNDED" : "RESTORING";
  const refund = await deps.db
    .begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${input.provider_ref}, 71464))`;
      const [row] = await tx<
        (PointRefundRecord & { matches: boolean; payment_currency: string; paid_at: Date })[]
      >`
        SELECT r.id, r.order_id, r.refund_minor::text, r.points_atoms::text,
          r.bonus_points_atoms::text, r.bonus_debit_limit_atoms::text, r.state, r.provider_ref, r.created_at,
          r.provider_result = ${input}::jsonb AS matches, o.payment_currency, o.paid_at
        FROM public.point_refunds r JOIN public.point_orders o ON o.id = r.order_id
        WHERE r.id = ${refundId} AND r.order_id = ${orderId} FOR UPDATE OF r
      `;
      if (!row) throw new GatewayError(404, "not_found", "Points refund not found");
      if (row.state !== "READY") {
        if (
          row.matches &&
          (row.state === outcome || (outcome === "RESTORING" && row.state === "CANCELED"))
        ) {
          return row;
        }
        throw refundConflict("Refund does not accept this outcome");
      }
      if (
        input.action === "REFUND" &&
        (input.payment_currency !== row.payment_currency ||
          input.refund_minor !== row.refund_minor ||
          Date.parse(input.refunded_at) < row.paid_at.getTime() ||
          Date.parse(input.refunded_at) > Date.now() + PAYMENT_CLOCK_SKEW_MS)
      ) {
        throw new GatewayError(
          409,
          "refund_receipt_mismatch",
          "Refund receipt differs from the original refund quote",
        );
      }
      const [used] = await tx`
        SELECT 1 FROM public.point_orders WHERE uncredited_refund->>'provider_ref' = ${input.provider_ref}
        UNION ALL SELECT 1 FROM public.point_payment_exceptions WHERE refund_receipt->>'provider_ref' = ${input.provider_ref}
      `;
      if (used) throw refundConflict("Refund receipt already recorded");
      const [updated] = await tx<PointRefundRecord[]>`
        UPDATE public.point_refunds SET state = ${outcome}, provider_ref = ${input.provider_ref},
          provider_result = ${input}::jsonb, finalize_pending = ${outcome === "REFUNDED"},
          next_retry_at = clock_timestamp() + interval '1 minute'
        WHERE id = ${refundId}
        RETURNING ${refundRecordColumns(tx)}
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor: actor ?? null,
        action: "points.refund.resolve",
        targetType: "point_order",
        targetId: orderId,
        metadata: { refund_id: refundId, ...input },
      });
      return updated!;
    })
    .catch((error) => {
      if (extractPgErrno(error) === "23505") {
        throw refundConflict("Refund receipt already belongs to another refund");
      }
      throw error;
    });
  if (refund.state === "REFUNDED") {
    await finalizePointRefund(deps, refund, await getPointOrder(deps, orderId)).catch(
      () => undefined,
    );
  } else if (refund.state === "RESTORING") {
    return applyPointRefund(deps, refund, await getPointOrder(deps, orderId));
  }
  return refundView(refund);
}

export async function reconcilePointRefunds(deps: ConsoleDeps, signal: AbortSignal) {
  if (signal.aborted) return;
  const refunds = await deps.db<PointRefundRecord[]>`
    UPDATE public.point_refunds SET next_retry_at = now() + interval '1 minute'
    WHERE id IN (
      SELECT id FROM public.point_refunds
      WHERE (state IN ('DEBITING', 'RESTORING') OR finalize_pending) AND next_retry_at <= now()
      ORDER BY next_retry_at, id LIMIT 20 FOR UPDATE SKIP LOCKED
    )
    RETURNING ${refundRecordColumns(deps.db)}
  `;
  let failure: unknown = null;
  for (const refund of refunds) {
    if (signal.aborted) break;
    try {
      const order = await getPointOrder(deps, refund.order_id);
      if (refund.state === "REFUNDED") await finalizePointRefund(deps, refund, order);
      else await applyPointRefund(deps, refund, order);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
