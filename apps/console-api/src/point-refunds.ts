import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import { createConsoleDrizzle } from "./db/schema.ts";
import {
  bonusClawback,
  paidPointsValueMinor,
  PAYMENT_CLOCK_SKEW_MS,
  pointBonusRefundReference,
  pointRefundReference,
  refundPaidPoints,
  refundWindowOpen,
} from "./point-billing-policy.ts";
import { getPointOrder, orderColumns, orderNotFound, type PointOrder } from "./point-purchases.ts";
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
  created_at: Date;
};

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
    state, provider_ref, created_at`;
}

const refundConflict = (message: string) => new GatewayError(409, "refund_conflict", message);

export function listPointRefunds(deps: ConsoleDeps, orderId: string) {
  return deps.db<PointRefund[]>`
    SELECT ${refundColumns(deps.db)} FROM public.point_refunds
    WHERE order_id = ${orderId} ORDER BY created_at, id
  `;
}

async function getPointRefund(deps: ConsoleDeps, id: string) {
  const [row] = await deps.db<PointRefund[]>`
    SELECT ${refundColumns(deps.db)} FROM public.point_refunds WHERE id = ${id}
  `;
  return row ?? null;
}

function retryable(error: unknown) {
  return (
    error instanceof GatewayError &&
    (error.status >= 500 || error.status === 429 || error.code === "active_wallet_leases")
  );
}

function insufficient(error: unknown) {
  return error instanceof GatewayError && error.code === "insufficient_balance";
}

async function bonusAvailable(deps: ConsoleDeps, lotId: string) {
  const lot = (await deps.gateway.queryWalletLots([lotId])).get(lotId);
  return lot && !lot.expired ? BigInt(lot.available_atoms) : 0n;
}

async function settleBonusAmount(
  deps: ConsoleDeps,
  refund: PointRefund,
  order: PointOrder,
  persisted: bigint | null,
) {
  const amount = bonusClawback({
    paymentMinor: BigInt(order.payment_minor),
    bonusPointsAtoms: BigInt(order.bonus_points_atoms),
    refundMinor: BigInt(refund.refund_minor),
    bonusAvailableAtoms: order.bonus_lot_id ? await bonusAvailable(deps, order.bonus_lot_id) : 0n,
  });
  const [settled] = await deps.db<{ bonus_points_atoms: string | null }[]>`
    UPDATE public.point_refunds SET bonus_points_atoms = ${amount.toString()}::numeric
    WHERE id = ${refund.id} AND state = 'DEBITING'
      AND bonus_points_atoms IS NOT DISTINCT FROM ${persisted?.toString() ?? null}::numeric
    RETURNING bonus_points_atoms::text
  `;
  if (settled) return amount;
  const [current] = await deps.db<{ bonus_points_atoms: string | null }[]>`
    SELECT bonus_points_atoms::text FROM public.point_refunds WHERE id = ${refund.id}
  `;
  const stored = current?.bonus_points_atoms;
  return stored === undefined || stored === null ? null : BigInt(stored);
}

async function debitRefundPoints(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  refund: PointRefund,
  order: PointOrder,
): Promise<PointRefundState | null> {
  try {
    await deps.gateway.adjustWallet(gatewayAccountId, {
      currency: SERVICE_POINTS,
      external_ref: pointRefundReference + refund.id,
      delta_atoms: `-${refund.points_atoms}`,
      lot_kind: "CASH",
      target_lot_id: order.lot_id!,
      reason: "Reserve points for purchase refund",
    });
  } catch (error) {
    if (retryable(error)) return null;
    if (insufficient(error)) return "REJECTED";
    throw error;
  }
  let persisted = refund.bonus_points_atoms === null ? null : BigInt(refund.bonus_points_atoms);
  if (!order.bonus_lot_id) {
    if (persisted === null && (await settleBonusAmount(deps, refund, order, null)) === null) {
      return null;
    }
    return "READY";
  }
  let amount = persisted;
  for (let attempt = 0; attempt < 2; attempt++) {
    amount ??= await settleBonusAmount(deps, refund, order, persisted);
    if (amount === null) return null;
    persisted = amount;
    if (amount === 0n) return "READY";
    try {
      await deps.gateway.adjustWallet(gatewayAccountId, {
        currency: SERVICE_POINTS,
        external_ref: pointBonusRefundReference + refund.id,
        delta_atoms: `-${amount}`,
        lot_kind: "GRANT",
        target_lot_id: order.bonus_lot_id,
        reason: "Claw back purchase bonus for refund",
      });
      return "READY";
    } catch (error) {
      if (retryable(error)) return null;
      if (!insufficient(error)) throw error;
      amount = null;
    }
  }
  return null;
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
    try {
      await deps.gateway.adjustWallet(gatewayAccountId, {
        currency: SERVICE_POINTS,
        external_ref: `restore:${restore.ref}`,
        delta_atoms: restore.atoms,
        lot_kind: restore.kind,
        target_lot_id: restore.lot,
        reverse_adjustment_ref: restore.ref,
        reason: "Restore points from canceled purchase refund",
      });
    } catch (error) {
      if (retryable(error)) return null;
      throw error;
    }
  }
  return "CANCELED";
}

async function applyPointRefund(deps: ConsoleDeps, refund: PointRefund, order: PointOrder) {
  if (refund.state !== "DEBITING" && refund.state !== "RESTORING") return refund;
  if (!order.lot_id) {
    throw new GatewayError(409, "points_not_credited", "Order points have not been credited");
  }
  const account = await deps.sync.admission.ensureBillingAccountSynced(order.billing_account_id);
  const next =
    refund.state === "DEBITING"
      ? await debitRefundPoints(deps, account.gatewayBillingAccountId, refund, order)
      : await restoreRefundPoints(deps, account.gatewayBillingAccountId, refund, order);
  if (next) {
    await deps.db`
      UPDATE public.point_refunds SET state = ${next}
      WHERE id = ${refund.id} AND state = ${refund.state}
    `;
  }
  return (await getPointRefund(deps, refund.id))!;
}

export async function beginPointRefund(
  deps: ConsoleDeps,
  orderId: string,
  input: { id: string; refund_minor: string },
  actor?: AuthUser,
) {
  const replay = await getPointRefund(deps, input.id);
  if (replay) {
    if (replay.order_id !== orderId || replay.refund_minor !== input.refund_minor) {
      throw refundConflict("Refund reference is already used");
    }
    return applyPointRefund(deps, replay, await getPointOrder(deps, orderId));
  }
  const order = await getPointOrder(deps, orderId);
  if (!order.lot_id || !order.paid_at) {
    throw new GatewayError(409, "points_not_credited", "Order points have not been credited");
  }
  if (!refundWindowOpen(order.paid_at, Date.now())) {
    throw new GatewayError(409, "refund_window_closed", "The refund window has closed");
  }
  if (order.bonus_credit_error && order.bonus_credit_error !== "credit_reference_conflict") {
    throw new GatewayError(
      409,
      "bonus_credit_pending",
      "Retry the bonus points before refunding this order",
    );
  }
  const lot = (await deps.gateway.queryWalletLots([order.lot_id])).get(order.lot_id);
  const paymentMinor = BigInt(order.payment_minor);
  const paidPoints = BigInt(order.points_atoms);
  const refundMinor = BigInt(input.refund_minor);
  const refundable = paidPointsValueMinor({
    paymentMinor,
    paidPointsAtoms: paidPoints,
    atoms: lot ? BigInt(lot.available_atoms) : 0n,
  });
  if (refundMinor > refundable) {
    throw new GatewayError(
      409,
      "refund_amount_exceeded",
      "Refund exceeds the refundable amount of the order",
    );
  }
  const points = refundPaidPoints({ paymentMinor, paidPointsAtoms: paidPoints, refundMinor });
  const refund = await deps.db
    .begin(async (tx) => {
      const [locked] = await tx<PointOrder[]>`
        SELECT ${orderColumns(tx)} FROM public.point_orders WHERE id = ${orderId} FOR UPDATE
      `;
      if (!locked) throw orderNotFound();
      const [busy] = await tx`
        SELECT 1 FROM public.point_refunds
        WHERE order_id = ${orderId} AND state IN ('DEBITING', 'READY', 'RESTORING')
      `;
      if (busy) throw new GatewayError(409, "refund_in_progress", "Another refund is in progress");
      const [created] = await tx<PointRefund[]>`
        INSERT INTO public.point_refunds (id, order_id, refund_minor, points_atoms, state, next_retry_at)
        VALUES (${input.id}, ${orderId}, ${input.refund_minor}::bigint, ${points.toString()}::numeric,
          'DEBITING', clock_timestamp() + interval '1 minute')
        RETURNING ${refundColumns(tx)}
      `;
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor: actor ?? null,
        action: "points.refund.begin",
        targetType: "point_order",
        targetId: orderId,
        metadata: { refund_id: input.id, refund_minor: input.refund_minor },
      });
      return created!;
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
        (PointRefund & { matches: boolean; payment_currency: string; paid_at: Date })[]
      >`
        SELECT r.id, r.order_id, r.refund_minor::text, r.points_atoms::text,
          r.bonus_points_atoms::text, r.state, r.provider_ref, r.created_at,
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
      const [updated] = await tx<PointRefund[]>`
        UPDATE public.point_refunds SET state = ${outcome}, provider_ref = ${input.provider_ref},
          provider_result = ${input}::jsonb, next_retry_at = clock_timestamp() + interval '1 minute'
        WHERE id = ${refundId}
        RETURNING ${refundColumns(tx)}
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
  return refund.state === "RESTORING"
    ? applyPointRefund(deps, refund, await getPointOrder(deps, orderId))
    : refund;
}

export async function reconcilePointRefunds(deps: ConsoleDeps, signal: AbortSignal) {
  if (signal.aborted) return;
  const refunds = await deps.db<PointRefund[]>`
    UPDATE public.point_refunds SET next_retry_at = now() + interval '1 minute'
    WHERE id IN (
      SELECT id FROM public.point_refunds
      WHERE state IN ('DEBITING', 'RESTORING') AND next_retry_at <= now()
      ORDER BY next_retry_at, id LIMIT 20 FOR UPDATE SKIP LOCKED
    )
    RETURNING ${refundColumns(deps.db)}
  `;
  let failure: unknown = null;
  for (const refund of refunds) {
    if (signal.aborted) break;
    try {
      await applyPointRefund(deps, refund, await getPointOrder(deps, refund.order_id));
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
