import type { SQL } from "bun";
import type {
  CustomerPeriodStatementFilter,
  CustomerPeriodStatementReport,
  CustomerPeriodStatementRow,
  CustomerPeriodStatementTotalRow,
  SupplierPeriodStatementFilter,
  SupplierPeriodStatementReport,
  SupplierPeriodStatementRow,
  SupplierPeriodStatementTotalRow,
} from "./types.ts";

function sumAtoms(values: readonly string[]): string {
  let total = 0n;
  for (const value of values) total += BigInt(value);
  return total.toString();
}

export function getSupplierPeriodStatement(
  source: SQL,
  input: SupplierPeriodStatementFilter,
): Promise<SupplierPeriodStatementReport> {
  return source.begin("isolation level repeatable read read only", async (db) => {
    const from = input.from ?? null;
    const to = input.to ?? null;
    const accountId = input.account_id ?? null;
    const currency = input.currency ?? null;

    const rows = await db<
      {
        account_id: string;
        account_name: string | null;
        account_state: string | null;
        currency: string;
        opening_balance_atoms: string;
        period_recharge_atoms: string;
        period_cost_atoms: string;
        period_adjustment_net_atoms: string;
        closing_balance_atoms: string;
        live_balance_atoms: string;
        live_reserved_atoms: string;
        unknown_reserved_atoms: string;
        unknown_attempt_count: number;
        pending_overrun_count: number;
        pending_overrun_excess_atoms: string;
      }[]
    >`
      WITH ledger_agg AS (
        SELECT
          entity_id AS account_id,
          currency,
          coalesce(sum(atoms) FILTER (
            WHERE account = 'upstream:available'
              AND ${from}::timestamptz IS NOT NULL
              AND created_at < ${from}::timestamptz
          ), 0) AS opening_balance_atoms,
          coalesce(sum(atoms) FILTER (
            WHERE account = 'upstream:available'
              AND kind = 'SUPPLIER_RECHARGE'
              AND (${from}::timestamptz IS NULL OR created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
          ), 0) AS period_recharge_atoms,
          coalesce(sum(atoms) FILTER (
            WHERE account = 'upstream:expense'
              AND kind = 'SUPPLIER_COST'
              AND (${from}::timestamptz IS NULL OR created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
          ), 0) AS period_cost_atoms,
          coalesce(sum(atoms) FILTER (
            WHERE account = 'upstream:available'
              AND kind = 'SUPPLIER_ADJUST'
              AND (${from}::timestamptz IS NULL OR created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
          ), 0) AS period_adjustment_net_atoms,
          coalesce(sum(atoms) FILTER (
            WHERE account = 'upstream:available'
              AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
          ), 0) AS closing_balance_atoms
        FROM public.ledger_entries
        WHERE side = 'SUPPLIER'
          AND (${accountId}::uuid IS NULL OR entity_id = ${accountId}::uuid)
          AND (${currency}::text IS NULL OR currency = ${currency}::text)
          AND (${to}::timestamptz IS NULL OR created_at < ${to}::timestamptz)
        GROUP BY entity_id, currency
      ),
      supplier_lease_spent AS (
        SELECT account_id, currency, coalesce(sum(spent_atoms), 0) AS spent
        FROM public.supplier_leases
        WHERE state = 'ACTIVE'
          AND (${accountId}::uuid IS NULL OR account_id = ${accountId}::uuid)
          AND (${currency}::text IS NULL OR currency = ${currency}::text)
        GROUP BY account_id, currency
      ),
      supplier_live AS (
        SELECT
          r.account_id,
          r.currency,
          r.balance_atoms + coalesce(sum(c.balance_atoms), 0) - coalesce(sls.spent, 0) AS live_balance_atoms,
          greatest(0, coalesce(sum(c.reserved_atoms), 0) - coalesce(sls.spent, 0)) AS live_reserved_atoms
        FROM public.supplier_root_balances r
        LEFT JOIN public.supplier_cells c
          ON c.account_id = r.account_id AND c.currency = r.currency
        LEFT JOIN supplier_lease_spent sls
          ON sls.account_id = r.account_id AND sls.currency = r.currency
        WHERE (${accountId}::uuid IS NULL OR r.account_id = ${accountId}::uuid)
          AND (${currency}::text IS NULL OR r.currency = ${currency}::text)
        GROUP BY r.account_id, r.currency, r.balance_atoms, sls.spent
      ),
      pending_hold_ids AS (
        SELECT request_id FROM public.billing_holds WHERE state = 'UNKNOWN'
        UNION
        SELECT request_id FROM public.billing_holds
        WHERE state IN ('SETTLED', 'RELEASED') AND supplier_holds @> '[{"state":"UNKNOWN"}]'
        UNION
        SELECT request_id FROM public.billing_holds
        WHERE supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb
      ),
      supplier_pending AS (
        SELECT
          (attempt->>'account_id')::uuid AS account_id,
          attempt->>'currency' AS currency,
          coalesce(sum((attempt->>'held_atoms')::numeric) FILTER (
            WHERE (attempt->>'state' = 'UNKNOWN' OR (h.state = 'UNKNOWN' AND attempt->>'state' = 'HELD'))
              AND jsonb_typeof(attempt->'held_atoms') = 'string'
              AND attempt->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          ), 0) AS unknown_reserved_atoms,
          count(*) FILTER (
            WHERE attempt->>'state' = 'UNKNOWN'
              OR (h.state = 'UNKNOWN' AND attempt->>'state' = 'HELD')
          )::int AS unknown_attempt_count,
          count(*) FILTER (
            WHERE attempt->'overrun'->>'state' = 'PENDING'
          )::int AS pending_overrun_count,
          coalesce(sum((attempt->'overrun'->>'excess_atoms')::numeric) FILTER (
            WHERE attempt->'overrun'->>'state' = 'PENDING'
              AND attempt->'overrun'->>'excess_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          ), 0) AS pending_overrun_excess_atoms
        FROM pending_hold_ids p
        JOIN public.billing_holds h USING (request_id)
        CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) attempt
        WHERE attempt->>'account_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          AND attempt->>'currency' IS NOT NULL
          AND (${accountId}::uuid IS NULL OR (attempt->>'account_id')::uuid = ${accountId}::uuid)
          AND (${currency}::text IS NULL OR attempt->>'currency' = ${currency}::text)
        GROUP BY (attempt->>'account_id')::uuid, attempt->>'currency'
      ),
      scopes AS (
        SELECT account_id, currency FROM ledger_agg
        UNION
        SELECT account_id, currency FROM supplier_live
        UNION
        SELECT account_id, currency FROM supplier_pending
      )
      SELECT
        s.account_id::text AS account_id,
        ua.name AS account_name,
        ua.state AS account_state,
        s.currency,
        coalesce(l.opening_balance_atoms, 0)::text AS opening_balance_atoms,
        coalesce(l.period_recharge_atoms, 0)::text AS period_recharge_atoms,
        coalesce(l.period_cost_atoms, 0)::text AS period_cost_atoms,
        coalesce(l.period_adjustment_net_atoms, 0)::text AS period_adjustment_net_atoms,
        coalesce(l.closing_balance_atoms, 0)::text AS closing_balance_atoms,
        coalesce(sl.live_balance_atoms, 0)::text AS live_balance_atoms,
        coalesce(sl.live_reserved_atoms, 0)::text AS live_reserved_atoms,
        coalesce(sp.unknown_reserved_atoms, 0)::text AS unknown_reserved_atoms,
        coalesce(sp.unknown_attempt_count, 0)::int AS unknown_attempt_count,
        coalesce(sp.pending_overrun_count, 0)::int AS pending_overrun_count,
        coalesce(sp.pending_overrun_excess_atoms, 0)::text AS pending_overrun_excess_atoms
      FROM scopes s
      LEFT JOIN public.upstream_accounts ua ON ua.id = s.account_id
      LEFT JOIN ledger_agg l ON l.account_id = s.account_id AND l.currency = s.currency
      LEFT JOIN supplier_live sl ON sl.account_id = s.account_id AND sl.currency = s.currency
      LEFT JOIN supplier_pending sp ON sp.account_id = s.account_id AND sp.currency = s.currency
      ORDER BY s.currency ASC, coalesce(ua.name, s.account_id::text) ASC
    `;

    const items: SupplierPeriodStatementRow[] = rows.map((row) => {
      const opening = BigInt(row.opening_balance_atoms);
      const recharge = BigInt(row.period_recharge_atoms);
      const cost = BigInt(row.period_cost_atoms);
      const adj = BigInt(row.period_adjustment_net_atoms);
      const closing = BigInt(row.closing_balance_atoms);
      return {
        ...row,
        unknown_attempt_count: Number(row.unknown_attempt_count),
        pending_overrun_count: Number(row.pending_overrun_count),
        reconciled: opening + recharge - cost + adj === closing,
      };
    });

    const grouped = new Map<string, SupplierPeriodStatementRow[]>();
    for (const item of items) {
      const list = grouped.get(item.currency) ?? [];
      list.push(item);
      grouped.set(item.currency, list);
    }

    const totals_by_currency: SupplierPeriodStatementTotalRow[] = [...grouped.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([curr, group]) => ({
        currency: curr,
        account_count: group.length,
        opening_balance_atoms: sumAtoms(group.map((r) => r.opening_balance_atoms)),
        period_recharge_atoms: sumAtoms(group.map((r) => r.period_recharge_atoms)),
        period_cost_atoms: sumAtoms(group.map((r) => r.period_cost_atoms)),
        period_adjustment_net_atoms: sumAtoms(group.map((r) => r.period_adjustment_net_atoms)),
        closing_balance_atoms: sumAtoms(group.map((r) => r.closing_balance_atoms)),
        live_balance_atoms: sumAtoms(group.map((r) => r.live_balance_atoms)),
        live_reserved_atoms: sumAtoms(group.map((r) => r.live_reserved_atoms)),
        unknown_reserved_atoms: sumAtoms(group.map((r) => r.unknown_reserved_atoms)),
        unknown_attempt_count: group.reduce((acc, r) => acc + r.unknown_attempt_count, 0),
        pending_overrun_count: group.reduce((acc, r) => acc + r.pending_overrun_count, 0),
        pending_overrun_excess_atoms: sumAtoms(group.map((r) => r.pending_overrun_excess_atoms)),
        reconciled: group.every((r) => r.reconciled),
      }));

    return {
      from,
      to,
      account_id: accountId,
      currency,
      items,
      totals_by_currency,
    };
  });
}

export function getCustomerPeriodStatement(
  source: SQL,
  input: CustomerPeriodStatementFilter,
): Promise<CustomerPeriodStatementReport> {
  return source.begin("isolation level repeatable read read only", async (db) => {
    const from = input.from ?? null;
    const to = input.to ?? null;
    const billingAccountId = input.billing_account_id ?? null;
    const currency = input.currency ?? null;
    const limit = Math.min(200, Math.max(1, input.limit ?? 50));
    const offset = Math.max(0, input.offset ?? 0);
    const stableOrder = input.order === "account";

    const statementCte = db`
      WITH matching_wallets AS (
        SELECT
          id AS wallet_id,
          billing_account_id,
          currency,
          available_atoms,
          reserved_atoms,
          debt_atoms,
          manual_frozen,
          evidence_disputed
        FROM public.wallets
        WHERE (${billingAccountId}::uuid IS NULL OR billing_account_id = ${billingAccountId}::uuid)
          AND (${currency}::text IS NULL OR currency = ${currency}::text)
      ),
      wallet_lease_spent AS (
        SELECT wl.wallet_id, coalesce(sum(wl.spent_atoms), 0) AS spent
        FROM public.wallet_leases wl
        JOIN matching_wallets mw ON mw.wallet_id = wl.wallet_id
        WHERE wl.state = 'ACTIVE'
        GROUP BY wl.wallet_id
      ),
      ledger_agg AS (
        SELECT
          e.entity_id AS wallet_id,
          coalesce(sum(e.atoms) FILTER (
            WHERE e.account LIKE 'lot:%:available'
              AND ${from}::timestamptz IS NOT NULL
              AND e.created_at < ${from}::timestamptz
          ), 0) AS opening_balance_atoms,
          coalesce(-sum(e.atoms) FILTER (
            WHERE e.account = 'system:receivable'
              AND ${from}::timestamptz IS NOT NULL
              AND e.created_at < ${from}::timestamptz
          ), 0) AS opening_debt_atoms,
          coalesce(-sum(e.atoms) FILTER (
            WHERE e.account = 'system:funding'
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_credit_atoms,
          coalesce(sum(e.atoms) FILTER (
            WHERE e.account IN ('system:revenue', 'system:moderation_loss')
              AND e.kind = 'SETTLE'
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_consumed_atoms,
          coalesce(-sum(e.atoms) FILTER (
            WHERE e.account = 'system:revenue'
              AND e.kind = 'REFUND'
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_refunded_atoms,
          coalesce(sum(e.atoms) FILTER (
            WHERE e.account LIKE 'lot:%:expired'
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_expired_atoms,
          coalesce(sum(e.atoms) FILTER (
            WHERE e.kind = 'TRANSFER'
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_transfer_net_atoms,
          coalesce(-sum(e.atoms) FILTER (
            WHERE (e.account = 'system:adjustment' OR (e.account = 'system:revenue' AND e.kind = 'ADJUST'))
              AND (${from}::timestamptz IS NULL OR e.created_at >= ${from}::timestamptz)
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS period_adjustment_net_atoms,
          coalesce(sum(e.atoms) FILTER (
            WHERE e.account LIKE 'lot:%:available'
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS closing_balance_atoms,
          coalesce(-sum(e.atoms) FILTER (
            WHERE e.account = 'system:receivable'
              AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
          ), 0) AS closing_debt_atoms
        FROM public.ledger_entries e
        JOIN matching_wallets mw ON mw.wallet_id = e.entity_id
        WHERE e.side = 'CUSTOMER'
          AND (${to}::timestamptz IS NULL OR e.created_at < ${to}::timestamptz)
        GROUP BY e.entity_id
      ),
      funding_split AS (
        SELECT
          f.entity_id AS wallet_id,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE coalesce(f.payload->>'kind', f.receipt->>'kind', wl.kind, 'CASH') = 'CASH'
          ), 0) AS period_cash_topup_atoms,
          coalesce(sum(f.amount_atoms) FILTER (
            WHERE coalesce(f.payload->>'kind', f.receipt->>'kind', wl.kind, 'CASH') = 'GRANT'
          ), 0) AS period_grant_atoms
        FROM public.funding_operations f
        JOIN matching_wallets mw ON mw.wallet_id = f.entity_id
        LEFT JOIN public.wallet_lots wl
          ON wl.id = CASE
            WHEN (f.receipt->>'lot_id') ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
            THEN (f.receipt->>'lot_id')::uuid
            ELSE NULL
          END
        WHERE f.side = 'CUSTOMER'
          AND f.kind = 'CREDIT'
          AND (${from}::timestamptz IS NULL OR f.created_at >= ${from}::timestamptz)
          AND (${to}::timestamptz IS NULL OR f.created_at < ${to}::timestamptz)
        GROUP BY f.entity_id
      ),
      statement_rows AS (
        SELECT
          mw.wallet_id::text AS wallet_id,
          mw.billing_account_id::text AS billing_account_id,
          mw.currency,
          coalesce(l.opening_balance_atoms, 0) AS opening_balance_atoms,
          coalesce(l.opening_debt_atoms, 0) AS opening_debt_atoms,
          coalesce(l.period_credit_atoms, 0) AS period_credit_atoms,
          coalesce(fs.period_cash_topup_atoms, 0) AS period_cash_topup_atoms,
          coalesce(fs.period_grant_atoms, 0) AS period_grant_atoms,
          coalesce(l.period_consumed_atoms, 0) AS period_consumed_atoms,
          coalesce(l.period_refunded_atoms, 0) AS period_refunded_atoms,
          coalesce(l.period_expired_atoms, 0) AS period_expired_atoms,
          coalesce(l.period_transfer_net_atoms, 0) AS period_transfer_net_atoms,
          coalesce(l.period_adjustment_net_atoms, 0) AS period_adjustment_net_atoms,
          coalesce(l.closing_balance_atoms, 0) AS closing_balance_atoms,
          coalesce(l.closing_debt_atoms, 0) AS closing_debt_atoms,
          mw.available_atoms AS live_available_atoms,
          greatest(0, mw.reserved_atoms - coalesce(wls.spent, 0)) AS live_reserved_atoms,
          mw.debt_atoms AS live_debt_atoms,
          mw.manual_frozen,
          mw.evidence_disputed
        FROM matching_wallets mw
        LEFT JOIN wallet_lease_spent wls ON wls.wallet_id = mw.wallet_id
        LEFT JOIN ledger_agg l ON l.wallet_id = mw.wallet_id
        LEFT JOIN funding_split fs ON fs.wallet_id = mw.wallet_id
      )
    `;

    const orderBy = stableOrder
      ? db`ORDER BY currency ASC, billing_account_id ASC, wallet_id ASC`
      : db`ORDER BY
          (period_consumed_atoms + period_credit_atoms + abs(period_transfer_net_atoms) + abs(period_adjustment_net_atoms)) DESC,
          abs(closing_balance_atoms - closing_debt_atoms) DESC,
          currency ASC,
          billing_account_id ASC`;

    const [pageRows, totalRows] = await Promise.all([
      db<
        {
          wallet_id: string;
          billing_account_id: string;
          currency: string;
          opening_balance_atoms: string;
          opening_debt_atoms: string;
          period_credit_atoms: string;
          period_cash_topup_atoms: string;
          period_grant_atoms: string;
          period_consumed_atoms: string;
          period_refunded_atoms: string;
          period_expired_atoms: string;
          period_transfer_net_atoms: string;
          period_adjustment_net_atoms: string;
          closing_balance_atoms: string;
          closing_debt_atoms: string;
          live_available_atoms: string;
          live_reserved_atoms: string;
          live_debt_atoms: string;
          manual_frozen: boolean;
          evidence_disputed: boolean;
        }[]
      >`
        ${statementCte}
        SELECT
          wallet_id,
          billing_account_id,
          currency,
          opening_balance_atoms::text,
          opening_debt_atoms::text,
          period_credit_atoms::text,
          period_cash_topup_atoms::text,
          period_grant_atoms::text,
          period_consumed_atoms::text,
          period_refunded_atoms::text,
          period_expired_atoms::text,
          period_transfer_net_atoms::text,
          period_adjustment_net_atoms::text,
          closing_balance_atoms::text,
          closing_debt_atoms::text,
          live_available_atoms::text,
          live_reserved_atoms::text,
          live_debt_atoms::text,
          manual_frozen,
          evidence_disputed
        FROM statement_rows
        ${orderBy}
        LIMIT ${limit} OFFSET ${offset}
      `,
      db<
        {
          currency: string;
          account_count: number;
          opening_balance_atoms: string;
          opening_debt_atoms: string;
          period_credit_atoms: string;
          period_cash_topup_atoms: string;
          period_grant_atoms: string;
          period_consumed_atoms: string;
          period_refunded_atoms: string;
          period_expired_atoms: string;
          period_transfer_net_atoms: string;
          period_adjustment_net_atoms: string;
          closing_balance_atoms: string;
          closing_debt_atoms: string;
          live_available_atoms: string;
          live_reserved_atoms: string;
          live_debt_atoms: string;
          all_reconciled: boolean;
        }[]
      >`
        ${statementCte}
        SELECT
          currency,
          count(*)::int AS account_count,
          coalesce(sum(opening_balance_atoms), 0)::text AS opening_balance_atoms,
          coalesce(sum(opening_debt_atoms), 0)::text AS opening_debt_atoms,
          coalesce(sum(period_credit_atoms), 0)::text AS period_credit_atoms,
          coalesce(sum(period_cash_topup_atoms), 0)::text AS period_cash_topup_atoms,
          coalesce(sum(period_grant_atoms), 0)::text AS period_grant_atoms,
          coalesce(sum(period_consumed_atoms), 0)::text AS period_consumed_atoms,
          coalesce(sum(period_refunded_atoms), 0)::text AS period_refunded_atoms,
          coalesce(sum(period_expired_atoms), 0)::text AS period_expired_atoms,
          coalesce(sum(period_transfer_net_atoms), 0)::text AS period_transfer_net_atoms,
          coalesce(sum(period_adjustment_net_atoms), 0)::text AS period_adjustment_net_atoms,
          coalesce(sum(closing_balance_atoms), 0)::text AS closing_balance_atoms,
          coalesce(sum(closing_debt_atoms), 0)::text AS closing_debt_atoms,
          coalesce(sum(live_available_atoms), 0)::text AS live_available_atoms,
          coalesce(sum(live_reserved_atoms), 0)::text AS live_reserved_atoms,
          coalesce(sum(live_debt_atoms), 0)::text AS live_debt_atoms,
          bool_and(
            (opening_balance_atoms - opening_debt_atoms)
              + period_credit_atoms
              - period_consumed_atoms
              + period_refunded_atoms
              - period_expired_atoms
              + period_transfer_net_atoms
              + period_adjustment_net_atoms
            = (closing_balance_atoms - closing_debt_atoms)
          ) AS all_reconciled
        FROM statement_rows
        GROUP BY currency
        ORDER BY currency ASC
      `,
    ]);

    const items: CustomerPeriodStatementRow[] = pageRows.map((row) => {
      const openingBal = BigInt(row.opening_balance_atoms);
      const openingDebt = BigInt(row.opening_debt_atoms);
      const openingNet = openingBal - openingDebt;
      const credit = BigInt(row.period_credit_atoms);
      const consumed = BigInt(row.period_consumed_atoms);
      const refunded = BigInt(row.period_refunded_atoms);
      const expired = BigInt(row.period_expired_atoms);
      const transfer = BigInt(row.period_transfer_net_atoms);
      const adjustment = BigInt(row.period_adjustment_net_atoms);
      const closingBal = BigInt(row.closing_balance_atoms);
      const closingDebt = BigInt(row.closing_debt_atoms);
      const closingNet = closingBal - closingDebt;
      return {
        ...row,
        opening_net_atoms: openingNet.toString(),
        closing_net_atoms: closingNet.toString(),
        reconciled:
          openingNet + credit - consumed + refunded - expired + transfer + adjustment ===
          closingNet,
      };
    });

    let total = 0;
    const totals_by_currency: CustomerPeriodStatementTotalRow[] = totalRows.map((row) => {
      const count = Number(row.account_count);
      total += count;
      const openingNet = BigInt(row.opening_balance_atoms) - BigInt(row.opening_debt_atoms);
      const closingNet = BigInt(row.closing_balance_atoms) - BigInt(row.closing_debt_atoms);
      return {
        currency: row.currency,
        account_count: count,
        opening_balance_atoms: row.opening_balance_atoms,
        opening_debt_atoms: row.opening_debt_atoms,
        opening_net_atoms: openingNet.toString(),
        period_credit_atoms: row.period_credit_atoms,
        period_cash_topup_atoms: row.period_cash_topup_atoms,
        period_grant_atoms: row.period_grant_atoms,
        period_consumed_atoms: row.period_consumed_atoms,
        period_refunded_atoms: row.period_refunded_atoms,
        period_expired_atoms: row.period_expired_atoms,
        period_transfer_net_atoms: row.period_transfer_net_atoms,
        period_adjustment_net_atoms: row.period_adjustment_net_atoms,
        closing_balance_atoms: row.closing_balance_atoms,
        closing_debt_atoms: row.closing_debt_atoms,
        closing_net_atoms: closingNet.toString(),
        live_available_atoms: row.live_available_atoms,
        live_reserved_atoms: row.live_reserved_atoms,
        live_debt_atoms: row.live_debt_atoms,
        reconciled: Boolean(row.all_reconciled),
      };
    });

    return {
      from,
      to,
      billing_account_id: billingAccountId,
      currency,
      items,
      total,
      limit,
      offset,
      totals_by_currency,
    };
  });
}
