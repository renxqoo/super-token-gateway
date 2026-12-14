import type { SQL } from "bun";
import { GatewayError } from "@gateway/contracts";
import {
  paidPointsValueMinor,
  pointsValueMinor,
  type PointOrderState,
} from "./point-billing-policy.ts";
import {
  describePointOrders,
  orderWithRefundsColumns,
  type PointOrderWithRefunds,
} from "./point-purchases.ts";
import type { ConsoleDeps } from "./routes/shared.ts";

export type PointOrderQueueFilter =
  | PointOrderState
  | "ATTENTION"
  | "BONUS_FAILURE"
  | "PAYMENT_EXCEPTION"
  | "REFUND_IN_PROGRESS"
  | "HAS_REFUND";

function stateCondition(sql: SQL, state: PointOrderQueueFilter | undefined): SQL.Query<unknown> {
  switch (state) {
    case undefined:
      return sql`true`;
    case "PENDING":
      return sql`paid_at IS NULL AND expires_at > now()`;
    case "EXPIRED":
      return sql`paid_at IS NULL AND expires_at <= now()`;
    case "PAID":
      return sql`paid_at IS NOT NULL AND credited_at IS NULL AND credit_hold_reason IS NULL`;
    case "CREDITED":
      return sql`credited_at IS NOT NULL`;
    case "PAYMENT_REVIEW":
      return sql`credit_hold_reason IS NOT NULL AND uncredited_refund IS NULL`;
    case "REFUNDED":
      return sql`uncredited_refund IS NOT NULL`;
    case "BONUS_FAILURE":
      return sql`bonus_credit_error IS NOT NULL`;
    case "PAYMENT_EXCEPTION":
      return sql`EXISTS (SELECT 1 FROM public.point_payment_exceptions e WHERE e.order_id = point_orders.id AND e.refund_receipt IS NULL)`;
    case "HAS_REFUND":
      return sql`(uncredited_refund IS NOT NULL OR EXISTS (SELECT 1 FROM public.point_refunds r WHERE r.order_id = point_orders.id AND r.state = 'REFUNDED'))`;
    case "REFUND_IN_PROGRESS":
      return sql`EXISTS (SELECT 1 FROM public.point_refunds r WHERE r.order_id = point_orders.id AND (r.state IN ('DEBITING','READY','RESTORING') OR r.finalize_pending))`;
    case "ATTENTION":
      return sql`(${stateCondition(sql, "PAID")} OR ${stateCondition(sql, "PAYMENT_REVIEW")} OR ${stateCondition(sql, "BONUS_FAILURE")} OR ${stateCondition(sql, "PAYMENT_EXCEPTION")} OR ${stateCondition(sql, "REFUND_IN_PROGRESS")})`;
  }
}

type PointAttention = {
  awaiting_credit: number;
  payment_review: number;
  bonus_failures: number;
  payment_exceptions: number;
  refunds_in_progress: number;
};

export async function readPointAttention(sql: SQL, countOrders = false): Promise<PointAttention> {
  const relatedCount = countOrders ? sql`count(DISTINCT order_id)::int` : sql`count(*)::int`;
  const [attention] = await sql<PointAttention[]>`
    SELECT
      (SELECT count(*)::int FROM public.point_orders WHERE paid_at IS NOT NULL
        AND credited_at IS NULL AND credit_hold_reason IS NULL) AS awaiting_credit,
      (SELECT count(*)::int FROM public.point_orders WHERE credit_hold_reason IS NOT NULL
        AND uncredited_refund IS NULL) AS payment_review,
      (SELECT count(*)::int FROM public.point_orders WHERE bonus_credit_error IS NOT NULL)
        AS bonus_failures,
      (SELECT ${relatedCount} FROM public.point_payment_exceptions WHERE refund_receipt IS NULL)
        AS payment_exceptions,
      (SELECT ${relatedCount} FROM public.point_refunds
        WHERE state IN ('DEBITING', 'READY', 'RESTORING') OR finalize_pending) AS refunds_in_progress
  `;
  return attention!;
}

export async function listPointOrderQueue(
  deps: ConsoleDeps,
  query: {
    state?: PointOrderQueueFilter | undefined;
    billingAccountId?: string | undefined;
    search?: string | undefined;
    from?: string | undefined;
    to?: string | undefined;
    limit: number;
    offset: number;
  },
) {
  const sql = deps.db;
  const account = query.billingAccountId
    ? sql`point_orders.billing_account_id = ${query.billingAccountId}`
    : sql`true`;
  const trimmedSearch = query.search?.trim();
  const searchPattern = trimmedSearch ? `%${trimmedSearch}%` : null;
  const searchCond = searchPattern
    ? sql`(
        point_orders.id::text ILIKE ${searchPattern}
        OR coalesce(point_orders.payment_ref, '') ILIKE ${searchPattern}
        OR point_orders.package_name ILIKE ${searchPattern}
        OR EXISTS (
          SELECT 1
          FROM public.billing_accounts ba
          JOIN public.organizations o ON o.id = ba.org_id
          LEFT JOIN public.users u ON u.id = o.owner_user_id
          WHERE ba.id = point_orders.billing_account_id
            AND (
              ba.name ILIKE ${searchPattern}
              OR o.name ILIKE ${searchPattern}
              OR coalesce(u.email, '') ILIKE ${searchPattern}
            )
        )
      )`
    : sql`true`;
  const fromCond = query.from
    ? sql`point_orders.created_at >= ${query.from}::timestamptz`
    : sql`true`;
  const toCond = query.to ? sql`point_orders.created_at < ${query.to}::timestamptz` : sql`true`;
  const [rows, countRows, attention] = await Promise.all([
    sql<PointOrderWithRefunds[]>`
      SELECT ${orderWithRefundsColumns(sql)} FROM public.point_orders
      WHERE ${stateCondition(sql, query.state)} AND ${account} AND ${searchCond} AND ${fromCond} AND ${toCond}
      ORDER BY created_at DESC, id LIMIT ${query.limit} OFFSET ${query.offset}
    `,
    sql<{ total: number }[]>`
      SELECT count(*)::int AS total FROM public.point_orders
      WHERE ${stateCondition(sql, query.state)} AND ${account} AND ${searchCond} AND ${fromCond} AND ${toCond}
    `,
    readPointAttention(sql, true),
  ]);
  return {
    items: await describePointOrders(deps, rows, { audit: true }),
    total: Number(countRows[0]?.total ?? 0),
    attention,
    limit: query.limit,
    offset: query.offset,
  };
}

export const salesMetrics = [
  "paid_minor",
  "refunded_minor",
  "refunding_minor",
  "deferred_minor",
  "recognized_minor",
] as const;

type SummaryRow = {
  id: string;
  package_name: string;
  paid_at: Date;
  payment_currency: string;
  payment_minor_digits: number;
  payment_minor: string;
  points_atoms: string;
  bonus_points_atoms: string;
  anchor_numerator: string;
  anchor_denominator: string;
  lot_id: string;
  bonus_lot_id: string | null;
  refunded_minor: string;
  refunding_minor: string;
};

type CurrencySummary = {
  payment_currency: string;
  payment_minor_digits: number;
  order_count: number;
  paid_minor: bigint;
  refunded_minor: bigint;
  refunding_minor: bigint;
  deferred_minor: bigint;
  recognized_minor: bigint;
  bonus_issued_atoms: bigint;
  bonus_remaining_atoms: bigint;
  bonus_expired_atoms: bigint;
  bonus_clawed_back_atoms: bigint;
  bonus_other_adjusted_atoms: bigint;
  bonus_consumed_atoms: bigint;
  bonus_consumed_minor: bigint;
};

export async function summarizePointSales(
  deps: ConsoleDeps,
  range: { from?: string | undefined; to?: string | undefined },
  breakdown?: {
    metric: (typeof salesMetrics)[number];
    currency: string;
    digits: number;
    limit: number;
    offset: number;
  },
) {
  const sql = deps.db;
  const rows = await sql<SummaryRow[]>`
    SELECT o.id, o.package_name, o.paid_at, o.payment_currency, o.payment_minor_digits, o.payment_minor::text, o.points_atoms::text,
      o.bonus_points_atoms::text, o.anchor_numerator::text, o.anchor_denominator::text,
      o.lot_id, o.bonus_lot_id,
      coalesce(sum(r.refund_minor) FILTER (WHERE r.state = 'REFUNDED'), 0)::text AS refunded_minor,
      coalesce(sum(r.refund_minor) FILTER (WHERE r.state IN ('DEBITING', 'READY', 'RESTORING')), 0)::text
        AS refunding_minor
    FROM public.point_orders o
    LEFT JOIN public.point_refunds r ON r.order_id = o.id
    WHERE o.credited_at IS NOT NULL
      AND ${range.from ? sql`o.paid_at >= ${range.from}::timestamptz` : sql`true`}
      AND ${range.to ? sql`o.paid_at < ${range.to}::timestamptz` : sql`true`}
    GROUP BY o.id ORDER BY o.paid_at DESC, o.id
  `;
  const lots = await deps.gateway.ext.queryWalletLots(
    rows.flatMap((row) => (row.bonus_lot_id ? [row.lot_id, row.bonus_lot_id] : [row.lot_id])),
  );
  const totals = new Map<string, CurrencySummary>();
  const entries: { order_id: string; package_name: string; paid_at: Date; amount_minor: string }[] =
    [];
  let matching = 0;
  for (const row of rows) {
    const key = `${row.payment_currency}:${row.payment_minor_digits}`;
    const total = totals.get(key) ?? {
      payment_currency: row.payment_currency,
      payment_minor_digits: row.payment_minor_digits,
      order_count: 0,
      paid_minor: 0n,
      refunded_minor: 0n,
      refunding_minor: 0n,
      deferred_minor: 0n,
      recognized_minor: 0n,
      bonus_issued_atoms: 0n,
      bonus_remaining_atoms: 0n,
      bonus_expired_atoms: 0n,
      bonus_clawed_back_atoms: 0n,
      bonus_other_adjusted_atoms: 0n,
      bonus_consumed_atoms: 0n,
      bonus_consumed_minor: 0n,
    };
    totals.set(key, total);
    const paymentMinor = BigInt(row.payment_minor);
    const paid = lots.get(row.lot_id);
    const bonus = row.bonus_lot_id ? lots.get(row.bonus_lot_id) : undefined;
    if (!paid || (row.bonus_lot_id && !bonus)) {
      throw new GatewayError(
        503,
        "points_sales_lot_unavailable",
        "Points sales require all credited wallet lots",
      );
    }
    const refunded = BigInt(row.refunded_minor);
    const refundRequested = BigInt(row.refunding_minor);
    const recognized = paidPointsValueMinor({
      paymentMinor,
      paidPointsAtoms: BigInt(row.points_atoms),
      atoms: BigInt(paid.spent_atoms) + BigInt(paid.transferred_spent_atoms),
    });
    const outstanding = paymentMinor - refunded - recognized;
    const refundable = outstanding > 0n ? outstanding : 0n;
    const refunding = refundRequested < refundable ? refundRequested : refundable;
    total.order_count += 1;
    total.paid_minor += paymentMinor;
    total.refunded_minor += refunded;
    total.refunding_minor += refunding;
    total.recognized_minor += recognized;
    total.deferred_minor += refundable - refunding;
    if (
      breakdown &&
      row.payment_currency === breakdown.currency &&
      row.payment_minor_digits === breakdown.digits
    ) {
      const amount = {
        paid_minor: paymentMinor,
        refunded_minor: refunded,
        refunding_minor: refunding,
        recognized_minor: recognized,
        deferred_minor: refundable - refunding,
      }[breakdown.metric];
      if (amount !== 0n) {
        if (matching >= breakdown.offset && entries.length < breakdown.limit)
          entries.push({
            order_id: row.id,
            package_name: row.package_name,
            paid_at: row.paid_at,
            amount_minor: amount.toString(),
          });
        matching++;
      }
    }
    if (!bonus) continue;
    const unspent =
      BigInt(bonus.available_atoms) +
      BigInt(bonus.reserved_atoms) +
      BigInt(bonus.allocated_available_atoms ?? "0") +
      BigInt(bonus.allocated_reserved_atoms ?? "0");
    const remaining = bonus.expired ? 0n : unspent;
    const expired = BigInt(bonus.expired_atoms) + (bonus.expired ? unspent : 0n);
    const adjusted = BigInt(bonus.adjusted_atoms);
    const clawed = BigInt(bonus.refund_adjusted_atoms);
    const consumed = BigInt(bonus.spent_atoms);
    total.bonus_issued_atoms += BigInt(row.bonus_points_atoms);
    total.bonus_remaining_atoms += remaining;
    total.bonus_expired_atoms += expired;
    total.bonus_clawed_back_atoms += clawed;
    total.bonus_other_adjusted_atoms += adjusted - clawed;
    total.bonus_consumed_atoms += consumed;
    total.bonus_consumed_minor += pointsValueMinor(row.payment_minor_digits, consumed, {
      rate_numerator: row.anchor_numerator,
      rate_denominator: row.anchor_denominator,
    });
  }
  return {
    ...(breakdown && { breakdown: { items: entries, total: matching } }),
    from: range.from ?? null,
    to: range.to ?? null,
    items: [...totals.values()].map((total) => ({
      payment_currency: total.payment_currency,
      payment_minor_digits: total.payment_minor_digits,
      order_count: total.order_count,
      paid_minor: total.paid_minor.toString(),
      refunded_minor: total.refunded_minor.toString(),
      refunding_minor: total.refunding_minor.toString(),
      deferred_minor: total.deferred_minor.toString(),
      recognized_minor: total.recognized_minor.toString(),
      bonus: {
        issued_atoms: total.bonus_issued_atoms.toString(),
        remaining_atoms: total.bonus_remaining_atoms.toString(),
        expired_atoms: total.bonus_expired_atoms.toString(),
        clawed_back_atoms: total.bonus_clawed_back_atoms.toString(),
        other_adjusted_atoms: total.bonus_other_adjusted_atoms.toString(),
        consumed_atoms: total.bonus_consumed_atoms.toString(),
        consumed_minor: total.bonus_consumed_minor.toString(),
      },
    })),
  };
}
