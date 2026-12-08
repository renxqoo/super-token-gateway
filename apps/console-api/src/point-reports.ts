import type { SQL } from "bun";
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

export type PointOrderQueueFilter = PointOrderState | "ATTENTION";

const attentionOrder = (sql: SQL) => sql`
  (paid_at IS NOT NULL AND credited_at IS NULL AND credit_hold_reason IS NULL)
  OR (credit_hold_reason IS NOT NULL AND uncredited_refund IS NULL)
  OR bonus_credit_error IS NOT NULL
  OR EXISTS (SELECT 1 FROM public.point_payment_exceptions e
    WHERE e.order_id = point_orders.id AND e.refund_receipt IS NULL)
  OR EXISTS (SELECT 1 FROM public.point_refunds r
    WHERE r.order_id = point_orders.id AND r.state IN ('DEBITING', 'READY', 'RESTORING'))
`;

function stateCondition(sql: SQL, state: PointOrderQueueFilter | undefined) {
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
    case "ATTENTION":
      return sql`(${attentionOrder(sql)})`;
  }
}

export async function listPointOrderQueue(
  deps: ConsoleDeps,
  query: {
    state?: PointOrderQueueFilter | undefined;
    billingAccountId?: string | undefined;
    limit: number;
    offset: number;
  },
) {
  const sql = deps.db;
  const account = query.billingAccountId
    ? sql`billing_account_id = ${query.billingAccountId}`
    : sql`true`;
  const [rows, [attention]] = await Promise.all([
    sql<PointOrderWithRefunds[]>`
      SELECT ${orderWithRefundsColumns(sql)} FROM public.point_orders
      WHERE ${stateCondition(sql, query.state)} AND ${account}
      ORDER BY created_at DESC, id LIMIT ${query.limit} OFFSET ${query.offset}
    `,
    sql<
      {
        awaiting_credit: number;
        payment_review: number;
        bonus_failures: number;
        payment_exceptions: number;
        refunds_in_progress: number;
      }[]
    >`
      SELECT
        (SELECT count(*)::int FROM public.point_orders WHERE paid_at IS NOT NULL
          AND credited_at IS NULL AND credit_hold_reason IS NULL) AS awaiting_credit,
        (SELECT count(*)::int FROM public.point_orders WHERE credit_hold_reason IS NOT NULL
          AND uncredited_refund IS NULL) AS payment_review,
        (SELECT count(*)::int FROM public.point_orders WHERE bonus_credit_error IS NOT NULL)
          AS bonus_failures,
        (SELECT count(*)::int FROM public.point_payment_exceptions WHERE refund_receipt IS NULL)
          AS payment_exceptions,
        (SELECT count(*)::int FROM public.point_refunds
          WHERE state IN ('DEBITING', 'READY', 'RESTORING')) AS refunds_in_progress
    `,
  ]);
  return {
    items: await describePointOrders(deps, rows, { audit: true }),
    attention: attention!,
    limit: query.limit,
    offset: query.offset,
  };
}

type SummaryRow = {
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
  bonus_clawed_atoms: string;
};

type CurrencySummary = {
  payment_currency: string;
  payment_minor_digits: number;
  order_count: number;
  paid_minor: bigint;
  refunded_minor: bigint;
  refunding_minor: bigint;
  deferred_minor: bigint;
  bonus_issued_atoms: bigint;
  bonus_remaining_atoms: bigint;
  bonus_expired_atoms: bigint;
  bonus_clawed_back_atoms: bigint;
  bonus_consumed_atoms: bigint;
  bonus_consumed_minor: bigint;
};

export async function summarizePointSales(
  deps: ConsoleDeps,
  range: { from?: string | undefined; to?: string | undefined },
) {
  const sql = deps.db;
  const rows = await sql<SummaryRow[]>`
    SELECT o.payment_currency, o.payment_minor_digits, o.payment_minor::text, o.points_atoms::text,
      o.bonus_points_atoms::text, o.anchor_numerator::text, o.anchor_denominator::text,
      o.lot_id, o.bonus_lot_id,
      coalesce(sum(r.refund_minor) FILTER (WHERE r.state = 'REFUNDED'), 0)::text AS refunded_minor,
      coalesce(sum(r.refund_minor) FILTER (WHERE r.state IN ('DEBITING', 'READY', 'RESTORING')), 0)::text
        AS refunding_minor,
      coalesce(sum(r.bonus_points_atoms) FILTER (WHERE r.state IN ('READY', 'REFUNDED')), 0)::text
        AS bonus_clawed_atoms
    FROM public.point_orders o
    LEFT JOIN public.point_refunds r ON r.order_id = o.id
    WHERE o.credited_at IS NOT NULL
      AND ${range.from ? sql`o.paid_at >= ${range.from}::timestamptz` : sql`true`}
      AND ${range.to ? sql`o.paid_at < ${range.to}::timestamptz` : sql`true`}
    GROUP BY o.id
  `;
  const lots = await deps.gateway.queryWalletLots(
    rows.flatMap((row) => (row.bonus_lot_id ? [row.lot_id, row.bonus_lot_id] : [row.lot_id])),
  );
  const totals = new Map<string, CurrencySummary>();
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
      bonus_issued_atoms: 0n,
      bonus_remaining_atoms: 0n,
      bonus_expired_atoms: 0n,
      bonus_clawed_back_atoms: 0n,
      bonus_consumed_atoms: 0n,
      bonus_consumed_minor: 0n,
    };
    totals.set(key, total);
    const paymentMinor = BigInt(row.payment_minor);
    const paid = lots.get(row.lot_id);
    total.order_count += 1;
    total.paid_minor += paymentMinor;
    total.refunded_minor += BigInt(row.refunded_minor);
    total.refunding_minor += BigInt(row.refunding_minor);
    total.deferred_minor += paidPointsValueMinor({
      paymentMinor,
      paidPointsAtoms: BigInt(row.points_atoms),
      atoms: paid ? BigInt(paid.available_atoms) + BigInt(paid.reserved_atoms) : 0n,
    });
    const bonus = row.bonus_lot_id ? lots.get(row.bonus_lot_id) : undefined;
    if (!bonus) continue;
    const unspent = BigInt(bonus.available_atoms) + BigInt(bonus.reserved_atoms);
    const remaining = bonus.expired ? 0n : unspent;
    const expired = BigInt(bonus.expired_atoms) + (bonus.expired ? unspent : 0n);
    const clawed = BigInt(row.bonus_clawed_atoms);
    const consumed = BigInt(row.bonus_points_atoms) - remaining - expired - clawed;
    total.bonus_issued_atoms += BigInt(row.bonus_points_atoms);
    total.bonus_remaining_atoms += remaining;
    total.bonus_expired_atoms += expired;
    total.bonus_clawed_back_atoms += clawed;
    total.bonus_consumed_atoms += consumed;
    total.bonus_consumed_minor += pointsValueMinor(row.payment_minor_digits, consumed, {
      rate_numerator: row.anchor_numerator,
      rate_denominator: row.anchor_denominator,
    });
  }
  return {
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
      recognized_minor: (
        total.paid_minor -
        total.refunded_minor -
        total.refunding_minor -
        total.deferred_minor
      ).toString(),
      bonus: {
        issued_atoms: total.bonus_issued_atoms.toString(),
        remaining_atoms: total.bonus_remaining_atoms.toString(),
        expired_atoms: total.bonus_expired_atoms.toString(),
        clawed_back_atoms: total.bonus_clawed_back_atoms.toString(),
        consumed_atoms: total.bonus_consumed_atoms.toString(),
        consumed_minor: total.bonus_consumed_minor.toString(),
      },
    })),
  };
}
