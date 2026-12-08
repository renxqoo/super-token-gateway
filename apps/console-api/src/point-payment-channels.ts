import type { ConsoleDeps } from "./routes/shared.ts";

export const PAYMENT_CHANNEL_PATTERN = /^[a-z][a-z0-9_-]{0,31}$/;
export const CHANNEL_REFERENCE_PATTERN = /^[a-z][a-z0-9_-]{0,31}:\S+$/;
export const STATEMENT_MAX_RANGE_MS = 31 * 24 * 60 * 60_000;

type Page = { limit: number; offset: number };

export type ReadyPointRefund = {
  id: string;
  order_id: string;
  channel: string;
  payment_ref: string;
  payment_currency: string;
  payment_minor_digits: number;
  payment_minor: string;
  paid_at: Date;
  refund_minor: string;
  created_at: Date;
};

export type PointStatementEntry = {
  kind: "PAYMENT" | "REFUND";
  source: "ORDER_PAYMENT" | "EXCEPTION_PAYMENT" | "POINTS_REFUND" | "UNCREDITED_REFUND";
  channel: string;
  reference: string;
  order_id: string;
  payment_ref: string;
  currency: string;
  minor_digits: number | null;
  amount_minor: string;
  occurred_at: Date;
};

export async function listReadyPointRefunds(
  deps: ConsoleDeps,
  query: Page & { channel?: string | undefined },
) {
  const sql = deps.db;
  const items = await sql<ReadyPointRefund[]>`
    SELECT r.id, r.order_id, split_part(o.payment_ref, ':', 1) AS channel, o.payment_ref,
      o.payment_currency,
      o.payment_minor_digits, o.payment_minor::text, o.paid_at, r.refund_minor::text, r.created_at
    FROM public.point_refunds r JOIN public.point_orders o ON o.id = r.order_id
    WHERE r.state = 'READY'
      AND ${query.channel ? sql`split_part(o.payment_ref, ':', 1) = ${query.channel}` : sql`true`}
    ORDER BY r.created_at, r.id LIMIT ${query.limit} OFFSET ${query.offset}
  `;
  return { items, limit: query.limit, offset: query.offset };
}

export async function listPointStatement(
  deps: ConsoleDeps,
  query: Page & { channel?: string | undefined; from: string; to: string },
) {
  const sql = deps.db;
  const from = sql`${query.from}::timestamptz`;
  const to = sql`${query.to}::timestamptz`;
  const items = await sql<PointStatementEntry[]>`
    SELECT kind, source, split_part(reference, ':', 1) AS channel, reference, order_id,
      payment_ref, currency, minor_digits, amount_minor, occurred_at
    FROM (
      SELECT 'PAYMENT' AS kind, 'ORDER_PAYMENT' AS source, o.payment_ref AS reference,
        o.id AS order_id, o.payment_ref, o.payment_receipt->>'payment_currency' AS currency,
        o.payment_minor_digits::int AS minor_digits,
        o.payment_receipt->>'payment_minor' AS amount_minor,
        (o.payment_receipt->>'paid_at')::timestamptz AS occurred_at
      FROM public.point_orders o
      WHERE o.paid_at >= ${from} - interval '10 minutes' AND o.paid_at < ${to} + interval '1 second'
      UNION ALL
      SELECT 'PAYMENT', 'EXCEPTION_PAYMENT', e.payment_ref, e.order_id, e.payment_ref,
        e.receipt->>'payment_currency', c.minor_digits::int, e.receipt->>'payment_minor',
        (e.receipt->>'paid_at')::timestamptz
      FROM public.point_payment_exceptions e
      LEFT JOIN public.currencies c ON c.code = e.receipt->>'payment_currency'
      UNION ALL
      SELECT 'REFUND', 'POINTS_REFUND', r.provider_ref, r.order_id, o.payment_ref,
        o.payment_currency, o.payment_minor_digits::int, r.refund_minor::text,
        (r.provider_result->>'refunded_at')::timestamptz
      FROM public.point_refunds r JOIN public.point_orders o ON o.id = r.order_id
      WHERE r.state = 'REFUNDED'
      UNION ALL
      SELECT 'REFUND', 'UNCREDITED_REFUND', o.uncredited_refund->>'provider_ref', o.id,
        o.payment_ref, o.uncredited_refund->>'payment_currency', o.payment_minor_digits::int,
        o.uncredited_refund->>'refund_minor', (o.uncredited_refund->>'refunded_at')::timestamptz
      FROM public.point_orders o WHERE o.uncredited_refund IS NOT NULL
      UNION ALL
      SELECT 'REFUND', 'UNCREDITED_REFUND', e.refund_receipt->>'provider_ref', e.order_id,
        e.payment_ref, e.refund_receipt->>'payment_currency', c.minor_digits::int,
        e.refund_receipt->>'refund_minor', (e.refund_receipt->>'refunded_at')::timestamptz
      FROM public.point_payment_exceptions e
      LEFT JOIN public.currencies c ON c.code = e.refund_receipt->>'payment_currency'
      WHERE e.refund_receipt IS NOT NULL
    ) entries
    WHERE occurred_at >= ${from} AND occurred_at < ${to}
      AND ${query.channel ? sql`split_part(reference, ':', 1) = ${query.channel}` : sql`true`}
    ORDER BY occurred_at, reference, kind LIMIT ${query.limit} OFFSET ${query.offset}
  `;
  return { from: query.from, to: query.to, items, limit: query.limit, offset: query.offset };
}
