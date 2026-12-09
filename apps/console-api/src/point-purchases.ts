import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import { SERVICE_POINTS } from "@gateway/kernel";
import { recordAuditLog, type AuthUser } from "./auth.ts";
import { createConsoleDrizzle } from "./db/schema.ts";
import { currentPointAnchors } from "./point-anchors.ts";
import { findPackageOnSale, orderPaymentMinor, usablePointAnchor } from "./point-packages.ts";
import {
  allocatedBonusRefundLimit,
  bonusExpiresAt,
  bonusRefundBasis,
  paidPointsAtoms,
  PAYMENT_CLOCK_SKEW_MS,
  pointBonusReference,
  pointPurchaseReference,
  POINT_REFUND_WINDOW_MS,
  pointOrderState,
  refundablePaymentMinor,
  refundBlockedByBonus,
  refundWindowOpen,
  UNCREDITED_REFUND_PREPARED,
} from "./point-billing-policy.ts";
import { extractPgErrno, type ConsoleDeps } from "./routes/shared.ts";

export type PaymentConfirmation = {
  payment_ref: string;
  payment_currency: string;
  payment_minor: string;
  paid_at: string;
};

export type PointSettlement = {
  reference: string;
  currency: string;
  net_minor: string;
  fee_minor: string;
  settled_at: string;
};

type RecordedSettlement = PointSettlement & { minor_digits: number };

export type UncreditedRefund = {
  payment_ref: string;
  provider_ref: string;
  payment_currency: string;
  refund_minor: string;
  refunded_at: string;
};

type RetainedReason =
  "payment_amount_mismatch" | "payment_outside_quote_window" | "payment_duplicate";

export type PointOrder = {
  id: string;
  billing_account_id: string;
  package_id: string;
  package_name: string;
  amount_mode: "FIXED" | "CUSTOM" | null;
  payment_currency: string;
  payment_minor_digits: number;
  payment_minor: string;
  points_atoms: string;
  bonus_points_atoms: string;
  bonus_valid_days: number | null;
  bonus_expires_at: Date | null;
  anchor_fx_id: string;
  anchor_numerator: string;
  anchor_denominator: string;
  created_at: Date;
  expires_at: Date;
  payment_ref: string | null;
  payment_receipt: PaymentConfirmation | null;
  paid_at: Date | null;
  lot_id: string | null;
  bonus_lot_id: string | null;
  bonus_credit_error: string | null;
  bonus_credit_attempt_ids: string[];
  credited_at: Date | null;
  credit_hold_reason: string | null;
  uncredited_refund: UncreditedRefund | null;
  settlement: RecordedSettlement | null;
};

export type PointRefundTotals = {
  refunded_minor: string;
  refunded_points_atoms: string;
  refunded_bonus_atoms: string;
  refund_in_progress: boolean;
};

export type PointOrderWithRefunds = PointOrder & { refund_totals: PointRefundTotals };

export const orderNotFound = () => new GatewayError(404, "not_found", "Points order not found");

export function orderColumns(sql: SQL) {
  return sql`
    *, payment_minor::text, points_atoms::text, bonus_points_atoms::text,
    anchor_numerator::text, anchor_denominator::text
  `;
}

export function orderWithRefundsColumns(sql: SQL) {
  return sql`
    ${orderColumns(sql)},
    (SELECT row_to_json(totals) FROM (
      SELECT ${pointRefundTotalsColumns(sql)} FROM public.point_refunds
      WHERE order_id = point_orders.id
    ) totals) AS refund_totals
  `;
}

export function pointRefundTotalsColumns(sql: SQL) {
  return sql`
    coalesce(sum(refund_minor) FILTER (WHERE state = 'REFUNDED'), 0)::text AS refunded_minor,
    coalesce(sum(points_atoms) FILTER (WHERE state = 'REFUNDED'), 0)::text AS refunded_points_atoms,
    coalesce(sum(bonus_points_atoms) FILTER (WHERE state = 'REFUNDED'), 0)::text AS refunded_bonus_atoms,
    coalesce(bool_or(state IN ('DEBITING', 'READY', 'RESTORING')), false) AS refund_in_progress
  `;
}

export async function describePointOrders(
  deps: ConsoleDeps,
  orders: readonly PointOrderWithRefunds[],
  options: { checkoutBase?: string | undefined; audit?: boolean } = {},
) {
  const now = Date.now();
  const refundableLots = orders
    .filter(
      (order) =>
        order.lot_id &&
        order.paid_at &&
        !order.refund_totals.refund_in_progress &&
        !refundBlockedByBonus(order) &&
        refundWindowOpen(order.paid_at, now),
    )
    .flatMap((order) =>
      order.bonus_lot_id ? [order.lot_id!, order.bonus_lot_id] : [order.lot_id!],
    );
  const lots = await deps.gateway.ext.queryWalletLots(refundableLots);
  const accountMeta = new Map<
    string,
    { billing_account_name: string; org_name: string; owner_email: string | null }
  >();
  if (options.audit && orders.length > 0) {
    const accountIds = Array.from(new Set(orders.map((order) => order.billing_account_id)));
    const metaRows = await deps.db<
      {
        id: string;
        billing_account_name: string;
        org_name: string;
        owner_email: string | null;
      }[]
    >`
      SELECT
        ba.id::text AS id,
        ba.name AS billing_account_name,
        o.name AS org_name,
        u.email AS owner_email
      FROM public.billing_accounts ba
      JOIN public.organizations o ON o.id = ba.org_id
      LEFT JOIN public.users u ON u.id = o.owner_user_id
      WHERE ba.id = ANY(${accountIds}::uuid[])
    `;
    for (const row of metaRows) {
      accountMeta.set(row.id, {
        billing_account_name: row.billing_account_name,
        org_name: row.org_name,
        owner_email: row.owner_email,
      });
    }
  }
  return orders.map((order) => {
    const state = pointOrderState(order, now);
    const totals = order.refund_totals;
    const lot = order.lot_id ? lots.get(order.lot_id) : undefined;
    const paidRefundable =
      lot && !lot.expired && !totals.refund_in_progress && !refundBlockedByBonus(order)
        ? refundablePaymentMinor({
            paymentMinor: BigInt(order.payment_minor),
            paidPointsAtoms: BigInt(order.points_atoms),
            refundedMinor: BigInt(totals.refunded_minor),
            debitedAtoms: BigInt(totals.refunded_points_atoms),
            availableAtoms: BigInt(lot.available_atoms),
          })
        : 0n;
    const bonusLimit =
      paidRefundable > 0n && order.bonus_lot_id
        ? allocatedBonusRefundLimit(bonusRefundBasis(order, totals), lots.get(order.bonus_lot_id))
        : null;
    const bonusLimited = bonusLimit !== null && bonusLimit < paidRefundable;
    const checkout =
      options.checkoutBase && state === "PENDING" ? new URL(options.checkoutBase) : null;
    if (checkout) checkout.searchParams.set("order_id", order.id);
    const view = {
      id: order.id,
      billing_account_id: order.billing_account_id,
      package_id: order.package_id,
      package_name: order.package_name,
      payment_currency: order.payment_currency,
      payment_minor_digits: order.payment_minor_digits,
      payment_minor: order.payment_minor,
      points_atoms: order.points_atoms,
      bonus_points_atoms: order.bonus_points_atoms,
      bonus_valid_days: order.bonus_valid_days,
      bonus_expires_at: order.bonus_expires_at,
      bonus_credited: order.bonus_lot_id !== null,
      state,
      created_at: order.created_at,
      expires_at: order.expires_at,
      paid_at: order.paid_at,
      credited_at: order.credited_at,
      refunded_minor: order.uncredited_refund?.refund_minor ?? totals.refunded_minor,
      refund_in_progress: totals.refund_in_progress,
      refundable_minor: (bonusLimited ? bonusLimit : paidRefundable).toString(),
      ...(bonusLimited && { refund_limit_reason: "enterprise_bonus_allocated" as const }),
      refund_deadline: order.paid_at
        ? new Date(order.paid_at.getTime() + POINT_REFUND_WINDOW_MS)
        : null,
      checkout_url: checkout?.href ?? null,
    };
    if (!options.audit) return view;
    const meta = accountMeta.get(order.billing_account_id);
    return {
      ...view,
      billing_account_name: meta?.billing_account_name ?? null,
      org_name: meta?.org_name ?? null,
      owner_email: meta?.owner_email ?? null,
      anchor: {
        fx_rate_id: order.anchor_fx_id,
        points_numerator: order.anchor_numerator,
        points_denominator: order.anchor_denominator,
      },
      payment_ref: order.payment_ref,
      payment_receipt: order.payment_receipt,
      lot_id: order.lot_id,
      bonus_lot_id: order.bonus_lot_id,
      bonus_credit_error: order.bonus_credit_error,
      credit_hold_reason: order.credit_hold_reason,
      uncredited_refund: order.uncredited_refund,
      settlement: order.settlement,
    };
  });
}

export async function describePointOrder(
  deps: ConsoleDeps,
  id: string,
  options: Parameters<typeof describePointOrders>[2] = { audit: true },
) {
  const [row] = await deps.db<PointOrderWithRefunds[]>`
    SELECT ${orderWithRefundsColumns(deps.db)} FROM public.point_orders WHERE id = ${id}
  `;
  if (!row) throw orderNotFound();
  const [view] = await describePointOrders(deps, [row], options);
  return view!;
}

export async function listPointPaymentExceptions(deps: ConsoleDeps, orderId: string) {
  return deps.db<
    {
      payment_ref: string;
      receipt: PaymentConfirmation;
      reason: RetainedReason;
      refund_receipt: UncreditedRefund | null;
      minor_digits: number | null;
      created_at: Date;
    }[]
  >`
    SELECT payment_ref, receipt, reason, refund_receipt, minor_digits, created_at
    FROM public.point_payment_exceptions
    WHERE order_id = ${orderId} ORDER BY created_at, payment_ref
  `;
}

export async function findPointOrder(sql: SQL, id: string, lock = false) {
  const [row] = lock
    ? await sql<PointOrder[]>`
        SELECT ${orderColumns(sql)} FROM public.point_orders WHERE id = ${id} FOR UPDATE
      `
    : await sql<
        PointOrder[]
      >`SELECT ${orderColumns(sql)} FROM public.point_orders WHERE id = ${id}`;
  return row ?? null;
}

export async function getPointOrder(deps: ConsoleDeps, id: string) {
  const row = await findPointOrder(deps.db, id);
  if (!row) throw orderNotFound();
  return row;
}

type NewPointOrder = {
  id: string;
  package_id: string;
  payment_minor?: string | undefined;
  billingAccountId: string;
};

function replayPointOrder(order: PointOrder, input: NewPointOrder) {
  if (
    order.billing_account_id !== input.billingAccountId ||
    order.package_id !== input.package_id ||
    (order.amount_mode === "FIXED" && input.payment_minor !== undefined) ||
    (order.amount_mode === "CUSTOM" && input.payment_minor === undefined) ||
    (input.payment_minor !== undefined && input.payment_minor !== order.payment_minor)
  ) {
    throw new GatewayError(409, "point_order_conflict", "Order reference already used");
  }
  return { order, created: false };
}

export async function createPointOrder(deps: ConsoleDeps, input: NewPointOrder) {
  const existing = await findPointOrder(deps.db, input.id);
  if (existing) return replayPointOrder(existing, input);
  const pkg = await findPackageOnSale(deps, input.package_id);
  const paymentMinor = orderPaymentMinor(pkg, input.payment_minor);
  const anchor = usablePointAnchor(pkg, (await currentPointAnchors(deps))(pkg.payment_currency));
  if (!anchor) {
    throw new GatewayError(
      409,
      "points_anchor_unavailable",
      "Points are not on sale in this currency",
    );
  }
  const points = paidPointsAtoms(pkg.payment_minor_digits, BigInt(paymentMinor), anchor);
  const [created] = await deps.db<PointOrder[]>`
    INSERT INTO public.point_orders (
      id, billing_account_id, package_id, package_name, amount_mode, payment_currency, payment_minor_digits,
      payment_minor, points_atoms, bonus_points_atoms, bonus_valid_days, anchor_fx_id,
      anchor_numerator, anchor_denominator
    )
    VALUES (${input.id}, ${input.billingAccountId}, ${pkg.id}, ${pkg.name}, ${pkg.amount_mode}, ${pkg.payment_currency},
      ${pkg.payment_minor_digits}, ${paymentMinor}::bigint, ${points.toString()}::numeric, ${pkg.bonus_points_atoms}::numeric,
      ${pkg.bonus_valid_days}, ${anchor.id}, ${anchor.rate_numerator}::numeric,
      ${anchor.rate_denominator}::numeric)
    ON CONFLICT (id) DO NOTHING
    RETURNING ${orderColumns(deps.db)}
  `;
  if (created) return { order: created, created: true };
  return replayPointOrder(await getPointOrder(deps, input.id), input);
}

const referenceConflict = (code: string) =>
  code === "credit_external_ref_conflict" ? "credit_reference_conflict" : code;

type BonusCreditOutcome = {
  bonusLotId: string | null;
  bonusError: string | null;
  attemptId: string | null;
};

type IssueOutcome = { hold: string } | ({ lotId: string } & BonusCreditOutcome);

function rejectionCode(error: unknown) {
  return error instanceof GatewayError &&
    error.status >= 400 &&
    error.status < 500 &&
    error.status !== 429
    ? error.code
    : null;
}

async function creditLot(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  input: Parameters<ConsoleDeps["gateway"]["creditWallet"]>[1],
  receiptOnly = false,
) {
  const result = await deps.gateway.creditWallet(gatewayAccountId, input, receiptOnly);
  if (typeof result?.lot_id !== "string") {
    throw new GatewayError(502, "gateway_invalid_response", "Missing points lot receipt");
  }
  return result.lot_id;
}

function bonusCreditInput(order: PointOrder) {
  return {
    currency: SERVICE_POINTS,
    external_ref: pointBonusReference + order.id,
    amount_atoms: order.bonus_points_atoms,
    kind: "GRANT" as const,
    expires_at: order.bonus_expires_at?.toISOString() ?? null,
    reason: "Points purchase bonus",
  };
}

async function issueBonusLot(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  order: PointOrder,
): Promise<BonusCreditOutcome> {
  const attemptId = crypto.randomUUID();
  const [started] = await deps.db`
    UPDATE public.point_orders
    SET bonus_credit_attempt_ids = array_append(bonus_credit_attempt_ids, ${attemptId}::uuid),
      next_credit_attempt_at = CASE WHEN cardinality(bonus_credit_attempt_ids) = 0
        THEN clock_timestamp() + interval '1 minute' ELSE next_credit_attempt_at END
    WHERE id = ${order.id} AND bonus_lot_id IS NULL AND uncredited_refund IS NULL
      AND credit_hold_reason IS DISTINCT FROM ${UNCREDITED_REFUND_PREPARED}
      AND bonus_credit_error IS DISTINCT FROM 'credit_reference_conflict'
    RETURNING id
  `;
  if (!started) {
    const current = await getPointOrder(deps, order.id);
    if (current.bonus_lot_id) {
      return { bonusLotId: current.bonus_lot_id, bonusError: null, attemptId: null };
    }
    if (current.bonus_credit_error === "credit_reference_conflict") {
      return { bonusLotId: null, bonusError: current.bonus_credit_error, attemptId: null };
    }
    throw new GatewayError(409, "bonus_credit_unavailable", "Order does not accept a bonus credit");
  }
  try {
    const bonusLotId = await creditLot(deps, gatewayAccountId, bonusCreditInput(order));
    return { bonusLotId, bonusError: null, attemptId };
  } catch (error) {
    const code =
      error instanceof GatewayError && error.status !== 408 ? rejectionCode(error) : null;
    if (code && code !== "gateway_upstream_error") {
      return { bonusLotId: null, bonusError: referenceConflict(code), attemptId };
    }
    await deps.db`
      UPDATE public.point_orders SET bonus_credit_attempt_ids = CASE
        WHEN id = ANY(bonus_credit_attempt_ids) THEN array_remove(bonus_credit_attempt_ids, ${attemptId}::uuid)
        ELSE array_append(array_remove(bonus_credit_attempt_ids, ${attemptId}::uuid), id)
      END WHERE id = ${order.id} AND ${attemptId}::uuid = ANY(bonus_credit_attempt_ids)
    `;
    throw error;
  }
}

async function recoverBonusLot(
  deps: ConsoleDeps,
  gatewayAccountId: string,
  order: PointOrder,
): Promise<BonusCreditOutcome | null> {
  try {
    const bonusLotId = await creditLot(deps, gatewayAccountId, bonusCreditInput(order), true);
    return { bonusLotId, bonusError: null, attemptId: null };
  } catch (error) {
    if (!(error instanceof GatewayError)) throw error;
    if (error.code === "credit_receipt_not_found") return null;
    if (error.code === "credit_external_ref_conflict") {
      return { bonusLotId: null, bonusError: referenceConflict(error.code), attemptId: null };
    }
    throw error;
  }
}

async function issuePointLots(deps: ConsoleDeps, order: PointOrder): Promise<IssueOutcome> {
  let gatewayAccountId: string;
  let lotId: string;
  try {
    const account = await deps.sync.admission.ensureBillingAccountSynced(order.billing_account_id);
    if (account.currency !== SERVICE_POINTS) return { hold: "billing_unit_conflict" };
    gatewayAccountId = account.gatewayBillingAccountId;
    lotId = await creditLot(deps, gatewayAccountId, {
      currency: SERVICE_POINTS,
      external_ref: pointPurchaseReference + order.id,
      amount_atoms: order.points_atoms,
      kind: "CASH",
      reason: "Confirmed points purchase",
    });
  } catch (error) {
    const code = rejectionCode(error);
    if (!code) throw error;
    return { hold: referenceConflict(code) };
  }
  if (BigInt(order.bonus_points_atoms) === 0n)
    return { lotId, bonusLotId: null, bonusError: null, attemptId: null };
  return {
    lotId,
    ...(await issueBonusLot(deps, gatewayAccountId, order)),
  };
}

function bonusOutcomeIsFinal(outcome: BonusCreditOutcome) {
  return outcome.bonusLotId !== null || outcome.bonusError === "credit_reference_conflict";
}

function bonusCreditAttemptsAfterReceipt(sql: SQL, outcome: BonusCreditOutcome) {
  return sql`CASE WHEN ${bonusOutcomeIsFinal(outcome)}
    THEN '{}'::uuid[] ELSE array_remove(bonus_credit_attempt_ids, ${outcome.attemptId}::uuid) END`;
}

export async function creditPaidPointOrder(deps: ConsoleDeps, id: string) {
  const order = await getPointOrder(deps, id);
  if (order.credited_at) {
    return order.bonus_credit_attempt_ids.length > 0 ? retryBonusCredit(deps, order, true) : order;
  }
  if (
    !order.paid_at ||
    order.credit_hold_reason === UNCREDITED_REFUND_PREPARED ||
    (order.credit_hold_reason && order.bonus_credit_attempt_ids.length === 0)
  ) {
    return order;
  }
  const outcome = await issuePointLots(deps, order);
  const [updated] =
    "hold" in outcome
      ? await deps.db<PointOrder[]>`
          UPDATE public.point_orders SET credit_hold_reason = ${outcome.hold}
          WHERE id = ${id} AND credited_at IS NULL AND credit_hold_reason IS NULL
          RETURNING ${orderColumns(deps.db)}
        `
      : await deps.db<PointOrder[]>`
          UPDATE public.point_orders SET lot_id = ${outcome.lotId}, bonus_lot_id = ${outcome.bonusLotId},
            bonus_credit_error = CASE WHEN credited_at IS NULL OR ${bonusOutcomeIsFinal(outcome)}
              THEN ${outcome.bonusError} ELSE bonus_credit_error END,
            credited_at = COALESCE(credited_at, clock_timestamp()),
            bonus_credit_attempt_ids = ${bonusCreditAttemptsAfterReceipt(deps.db, outcome)},
            credit_hold_reason = NULL
          WHERE id = ${id} AND uncredited_refund IS NULL
            AND credit_hold_reason IS DISTINCT FROM ${UNCREDITED_REFUND_PREPARED}
            AND (credited_at IS NULL OR (
              lot_id = ${outcome.lotId} AND bonus_lot_id IS NULL
              AND (${bonusOutcomeIsFinal(outcome)} OR ${outcome.attemptId}::uuid = ANY(bonus_credit_attempt_ids))
            ))
          RETURNING ${orderColumns(deps.db)}
        `;
  return updated ?? getPointOrder(deps, id);
}

const creditRefused = (code: string) =>
  new GatewayError(409, code, "Gateway refused the points credit again");

async function retryBonusCredit(deps: ConsoleDeps, order: PointOrder, receiptOnly = false) {
  const account = await deps.sync.admission.ensureBillingAccountSynced(order.billing_account_id);
  const outcome = receiptOnly
    ? await recoverBonusLot(deps, account.gatewayBillingAccountId, order)
    : await issueBonusLot(deps, account.gatewayBillingAccountId, order);
  if (!outcome) return order;
  const [updated] = await deps.db<PointOrder[]>`
    UPDATE public.point_orders SET bonus_lot_id = ${outcome.bonusLotId}, bonus_credit_error = ${outcome.bonusError},
      bonus_credit_attempt_ids = ${bonusCreditAttemptsAfterReceipt(deps.db, outcome)}
    WHERE id = ${order.id} AND bonus_lot_id IS NULL AND bonus_credit_error IS NOT NULL
      AND (${bonusOutcomeIsFinal(outcome)} OR ${outcome.attemptId}::uuid = ANY(bonus_credit_attempt_ids))
    RETURNING ${orderColumns(deps.db)}
  `;
  return updated ?? getPointOrder(deps, order.id);
}

export async function retryPointCredit(deps: ConsoleDeps, id: string, actor: AuthUser) {
  const pending = await deps.db.begin(async (tx) => {
    const locked = await findPointOrder(tx, id, true);
    if (!locked) throw orderNotFound();
    const held =
      locked.credit_hold_reason !== null &&
      locked.credit_hold_reason !== "credit_reference_conflict" &&
      locked.credit_hold_reason !== UNCREDITED_REFUND_PREPARED &&
      locked.credit_hold_reason !== "point_purchase_credit_blocked" &&
      locked.uncredited_refund === null;
    const bonusRetryable =
      locked.bonus_credit_error !== null &&
      locked.bonus_credit_error !== "credit_reference_conflict";
    if (!held && !bonusRetryable) {
      throw new GatewayError(409, "credit_retry_unavailable", "Order has no credit to retry");
    }
    await recordAuditLog(createConsoleDrizzle(tx), {
      actor,
      action: "points.credit.retry",
      targetType: "point_order",
      targetId: id,
      metadata: {
        credit_hold_reason: locked.credit_hold_reason,
        bonus_credit_error: locked.bonus_credit_error,
      },
    });
    if (!held) return locked;
    const [released] = await tx<PointOrder[]>`
      UPDATE public.point_orders SET credit_hold_reason = NULL,
        next_credit_attempt_at = clock_timestamp() + interval '1 minute'
      WHERE id = ${id} RETURNING ${orderColumns(tx)}
    `;
    return released!;
  });
  if (pending.credited_at) {
    const order = await retryBonusCredit(deps, pending);
    if (order.bonus_credit_error) throw creditRefused(order.bonus_credit_error);
    return order;
  }
  const order = await creditPaidPointOrder(deps, id).catch(() => pending);
  if (order.credit_hold_reason) throw creditRefused(order.credit_hold_reason);
  return order;
}

export function sameRecord<T extends object>(saved: T, input: T) {
  return Object.entries(input).every(([key, value]) => saved[key as keyof T] === value);
}

export async function confirmPointPayment(
  deps: ConsoleDeps,
  id: string,
  input: PaymentConfirmation,
  actor?: AuthUser,
) {
  const paidAt = new Date(input.paid_at);
  if (paidAt.getTime() > Date.now() + PAYMENT_CLOCK_SKEW_MS) {
    throw new GatewayError(409, "payment_time_in_future", "Payment time is ahead of the server");
  }
  const receipt = { ...input, paid_at: paidAt.toISOString() };
  let confirmed: PointOrder | { retained: RetainedReason };
  try {
    confirmed = await deps.db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtextextended(${receipt.payment_ref}, 71463))`;
      const locked = await findPointOrder(tx, id, true);
      if (!locked) throw orderNotFound();
      const [retained] = await tx<
        {
          order_id: string;
          receipt: PaymentConfirmation;
          reason: RetainedReason;
        }[]
      >`
        SELECT order_id, receipt, reason FROM public.point_payment_exceptions
        WHERE payment_ref = ${receipt.payment_ref}
      `;
      if (retained) {
        if (retained.order_id === id && sameRecord(retained.receipt, receipt)) {
          return { retained: retained.reason };
        }
        throw new GatewayError(
          409,
          "payment_reference_conflict",
          "Payment reference belongs to another receipt",
        );
      }
      if (locked.payment_ref === receipt.payment_ref) {
        if (sameRecord(locked.payment_receipt!, receipt)) return locked;
        throw new GatewayError(
          409,
          "payment_receipt_conflict",
          "Payment reference was confirmed with different details",
        );
      }
      const [claimed] = await tx`
        SELECT 1 FROM public.point_orders WHERE payment_ref = ${receipt.payment_ref} AND id <> ${id}
      `;
      if (claimed) {
        throw new GatewayError(
          409,
          "payment_reference_conflict",
          "Payment reference belongs to another order",
        );
      }
      const retain = async (reason: RetainedReason) => {
        await tx`
          INSERT INTO public.point_payment_exceptions (payment_ref, order_id, receipt, reason, minor_digits)
          VALUES (${receipt.payment_ref}, ${id}, ${receipt}::jsonb, ${reason},
            CASE WHEN ${receipt.payment_currency} = ${locked.payment_currency} THEN ${locked.payment_minor_digits}::smallint
            ELSE (SELECT minor_digits FROM public.currencies WHERE code = ${receipt.payment_currency}) END)
        `;
        await recordAuditLog(createConsoleDrizzle(tx), {
          actor: actor ?? null,
          action: "points.payment.review",
          targetType: "point_order",
          targetId: id,
          metadata: { ...receipt, reason },
        });
        return { retained: reason };
      };
      if (
        locked.payment_currency !== receipt.payment_currency ||
        locked.payment_minor !== receipt.payment_minor
      ) {
        return retain("payment_amount_mismatch");
      }
      if (locked.paid_at) return retain("payment_duplicate");
      const [updated] = await tx<PointOrder[]>`
        UPDATE public.point_orders SET payment_ref = ${receipt.payment_ref},
          payment_receipt = ${receipt}::jsonb,
          paid_at = ${paidAt}::timestamptz,
          bonus_expires_at = ${bonusExpiresAt(paidAt, locked.bonus_valid_days)}::timestamptz,
          next_credit_attempt_at = clock_timestamp() + interval '1 minute'
        WHERE id = ${id} AND ${paidAt}::timestamptz BETWEEN
          date_trunc('milliseconds', created_at) AND date_trunc('milliseconds', expires_at)
        RETURNING ${orderColumns(tx)}
      `;
      if (!updated) return retain("payment_outside_quote_window");
      await recordAuditLog(createConsoleDrizzle(tx), {
        actor: actor ?? null,
        action: "points.payment.confirm",
        targetType: "point_order",
        targetId: id,
        metadata: receipt,
      });
      return updated;
    });
  } catch (error) {
    if (extractPgErrno(error) === "23505") {
      throw new GatewayError(
        409,
        "payment_reference_conflict",
        "Payment reference belongs to another order",
      );
    }
    throw error;
  }
  if ("retained" in confirmed) {
    throw new GatewayError(
      409,
      confirmed.retained,
      "Payment retained for reconciliation. Review the processor receipt before refunding.",
    );
  }
  try {
    return await creditPaidPointOrder(deps, id);
  } catch {
    return confirmed;
  }
}

export async function recordPointSettlement(
  deps: ConsoleDeps,
  id: string,
  input: PointSettlement,
  actor?: AuthUser,
) {
  return deps.db.begin(async (tx) => {
    const row = await findPointOrder(tx, id, true);
    if (!row) throw orderNotFound();
    if (row.settlement) {
      if (sameRecord(row.settlement, input)) return row;
      throw new GatewayError(
        409,
        "settlement_conflict",
        "Order already has a different settlement",
      );
    }
    const [currency] = await tx<{ minor_digits: number }[]>`
      SELECT minor_digits FROM public.currencies WHERE code = ${input.currency}
    `;
    if (!currency) throw new GatewayError(404, "currency_not_found", "Currency does not exist");
    if (
      !row.paid_at ||
      Date.parse(input.settled_at) < row.paid_at.getTime() ||
      Date.parse(input.settled_at) > Date.now() + PAYMENT_CLOCK_SKEW_MS
    ) {
      throw new GatewayError(
        409,
        "invalid_settlement_time",
        "Settlement must follow confirmed payment",
      );
    }
    const settlement: RecordedSettlement = { ...input, minor_digits: currency.minor_digits };
    const [updated] = await tx<PointOrder[]>`
      UPDATE public.point_orders SET settlement = ${settlement}::jsonb WHERE id = ${id}
      RETURNING ${orderColumns(tx)}
    `;
    await recordAuditLog(createConsoleDrizzle(tx), {
      actor: actor ?? null,
      action: "points.settlement.record",
      targetType: "point_order",
      targetId: id,
      metadata: input,
    });
    return updated!;
  });
}

export async function reconcilePointOrders(deps: ConsoleDeps, signal: AbortSignal) {
  if (signal.aborted) return;
  const rows = await deps.db<{ id: string }[]>`
    UPDATE public.point_orders SET next_credit_attempt_at = now() + interval '1 minute'
    WHERE id IN (
      SELECT id FROM public.point_orders WHERE next_credit_attempt_at <= now()
        AND ((paid_at IS NOT NULL AND credited_at IS NULL AND credit_hold_reason IS NULL)
          OR (cardinality(bonus_credit_attempt_ids) > 0 AND credit_hold_reason IS DISTINCT FROM ${UNCREDITED_REFUND_PREPARED}))
      ORDER BY next_credit_attempt_at, id LIMIT 20 FOR UPDATE SKIP LOCKED
    )
    RETURNING id
  `;
  let failure: unknown = null;
  for (const { id } of rows) {
    if (signal.aborted) break;
    try {
      await creditPaidPointOrder(deps, id);
    } catch (error) {
      failure ??= error;
    }
  }
  if (failure) throw failure;
}
