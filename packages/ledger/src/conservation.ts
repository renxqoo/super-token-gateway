import type { SQL } from "bun";
import { CELL_COUNT } from "./funds.ts";
import type { ConservationAudit } from "./types.ts";

export async function auditConservation(db: SQL): Promise<ConservationAudit> {
  const [audit] = await db`
        WITH open_holds AS MATERIALIZED (
          SELECT * FROM public.billing_holds WHERE state IN ('HELD', 'UNKNOWN')
        ), wallet_claims AS (
          SELECT wallet_id,
            sum(held_atoms - credit_atoms) FILTER (WHERE wallet_lease_id IS NULL) AS reserved,
            sum(credit_atoms) AS credit
          FROM open_holds GROUP BY wallet_id
        ), wallet_grants AS (
          SELECT wallet_id,
            sum(remaining_atoms + spent_atoms) AS reserved,
            sum(spent_atoms) AS spent
          FROM public.wallet_leases WHERE state = 'ACTIVE' GROUP BY wallet_id
        ), wallet_allocations AS (
          SELECT request_id, lease_id, wallet_id,
            CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (entry->>'lot_id')::uuid END AS lot_id,
            CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string'
                AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
              THEN (entry->>'amount_atoms')::numeric END AS reserved
          FROM (
            SELECT h.request_id, NULL::uuid AS lease_id, h.wallet_id, entry
            FROM open_holds h CROSS JOIN LATERAL jsonb_array_elements(h.lot_allocations) AS entry
            WHERE h.wallet_lease_id IS NULL
            UNION ALL
            SELECT NULL::uuid, l.id, l.wallet_id, entry
            FROM public.wallet_leases l CROSS JOIN LATERAL jsonb_array_elements(l.lot_allocations) AS entry
            WHERE l.state = 'ACTIVE'
          ) allocations
        ), wallet_valid_allocations AS (
          SELECT request_id, lease_id, wallet_id, lot_id, reserved
          FROM wallet_allocations WHERE lot_id IS NOT NULL AND reserved IS NOT NULL
        ), wallet_allocation_totals AS (
          SELECT request_id, lease_id, sum(reserved) AS reserved
          FROM wallet_valid_allocations GROUP BY request_id, lease_id
        ), wallet_lot_reservations AS (
          SELECT wallet_id, lot_id, sum(reserved) AS reserved
          FROM (
            SELECT wallet_id, lot_id, reserved FROM wallet_valid_allocations
            UNION ALL
            SELECT wallet_id, spent_lot_id, spent_atoms
            FROM public.wallet_leases WHERE state = 'ACTIVE' AND spent_atoms > 0
          ) contributions
          GROUP BY wallet_id, lot_id
        ), supplier_attempts AS MATERIALIZED (
          SELECT h.request_id, h.supplier_lease_id,
            h.state IN ('HELD', 'UNKNOWN') AS open_hold,
            coalesce(entry->>'state' IN ('HELD', 'UNKNOWN'), false) AS pending,
            coalesce(entry->>'state' = 'HELD', false) AS active_held,
            CASE WHEN entry->>'account_id' ~* '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
              THEN (entry->>'account_id')::uuid END AS account_id,
            CASE WHEN entry->>'currency' ~ '^[A-Z]{3,8}$' THEN entry->>'currency' END AS currency,
            CASE WHEN scope.cell_value >= 0 AND scope.cell_value < ${CELL_COUNT}::int
                AND scope.cell_value = trunc(scope.cell_value)
              THEN scope.cell_value::smallint END AS cell,
            CASE WHEN jsonb_typeof(entry->'held_atoms') = 'string'
                AND entry->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
              THEN (entry->>'held_atoms')::numeric END AS reserved
          FROM public.billing_holds h
          CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS entry
          CROSS JOIN LATERAL (
            SELECT CASE WHEN jsonb_typeof(entry->'cell') = 'number'
                OR (jsonb_typeof(entry->'cell') = 'string' AND entry->>'cell' ~ '^(0|[1-9][0-9]{0,4})$')
              THEN (entry->>'cell')::numeric END AS cell_value
          ) scope
          WHERE entry->>'state' IS DISTINCT FROM 'RELEASED' AND entry->>'state' IS DISTINCT FROM 'SETTLED'
            AND NOT (h.supplier_lease_id IS NOT NULL AND h.state = 'SETTLED'
              AND entry->>'state' IS NOT DISTINCT FROM 'HELD')
        ), supplier_claims AS (
          SELECT account_id, currency, cell, sum(reserved) AS reserved,
            bool_or(reserved IS NULL) AS invalid_amount
          FROM supplier_attempts
          WHERE supplier_lease_id IS NULL AND pending
            AND account_id IS NOT NULL AND currency IS NOT NULL AND cell IS NOT NULL
          GROUP BY account_id, currency, cell
        ), supplier_grants AS (
          SELECT account_id, currency, cell,
            sum(remaining_atoms + spent_atoms) AS reserved,
            sum(spent_atoms) AS spent
          FROM public.supplier_leases WHERE state = 'ACTIVE' GROUP BY account_id, currency, cell
        ), supplier_lease_claims AS (
          SELECT a.request_id, s.id AS lease_id, s.remaining_atoms,
            sum(a.reserved) FILTER (WHERE binding.matches) AS reserved,
            bool_or(NOT binding.matches OR a.reserved IS NULL) AS invalid_attempt
          FROM supplier_attempts a
          JOIN public.supplier_leases s ON s.id = a.supplier_lease_id AND s.state = 'ACTIVE'
          CROSS JOIN LATERAL (
            SELECT a.pending AND a.account_id IS NOT DISTINCT FROM s.account_id
              AND a.currency IS NOT DISTINCT FROM s.currency
              AND a.cell IS NOT DISTINCT FROM s.cell AS matches
          ) binding
          WHERE a.open_hold
          GROUP BY a.request_id, s.id, s.remaining_atoms
        ), supplier_lease_spent AS (
          SELECT account_id, currency, sum(spent) AS spent
          FROM supplier_grants
          GROUP BY account_id, currency
        ), key_claims AS (
          SELECT api_key_id, sum(key_reserved_atoms) AS reserved
          FROM open_holds
          WHERE api_key_id IS NOT NULL AND api_key_lease_id IS NULL AND key_reserved_atoms > 0
          GROUP BY api_key_id
        ), key_grants AS (
          SELECT api_key_id, sum(remaining_atoms + spent_atoms) AS reserved
          FROM public.api_key_leases
          WHERE state = 'ACTIVE'
          GROUP BY api_key_id
        ), customer_ledger AS (
          SELECT entity_id AS wallet_id,
            coalesce(sum(atoms) FILTER (WHERE account LIKE 'lot:%:available'), 0) AS lot_avail,
            coalesce(sum(atoms) FILTER (WHERE account LIKE 'lot:%:expired'), 0) AS lot_expired,
            coalesce(-sum(atoms) FILTER (WHERE account = 'system:receivable'), 0) AS debt
          FROM public.ledger_entries
          WHERE side = 'CUSTOMER'
          GROUP BY entity_id
        ), supplier_totals AS (
          SELECT r.account_id, r.currency,
            r.balance_atoms + coalesce(sum(c.balance_atoms), 0) - coalesce(sls.spent, 0) AS balance_atoms,
            r.spent_atoms + coalesce(sum(c.spent_atoms), 0) + coalesce(sls.spent, 0) AS spent_atoms
          FROM public.supplier_root_balances r
          LEFT JOIN public.supplier_cells c
            ON c.account_id = r.account_id AND c.currency = r.currency
          LEFT JOIN supplier_lease_spent sls
            ON sls.account_id = r.account_id AND sls.currency = r.currency
          GROUP BY r.account_id, r.currency, r.balance_atoms, r.spent_atoms, sls.spent
        ), supplier_ledger AS (
          SELECT entity_id AS account_id, currency,
            coalesce(sum(atoms) FILTER (WHERE account = 'upstream:available'), 0) AS balance_atoms,
            coalesce(sum(atoms) FILTER (WHERE account = 'upstream:expense'), 0) AS spent_atoms
          FROM public.ledger_entries
          WHERE side = 'SUPPLIER'
          GROUP BY entity_id, currency
        )
        SELECT
          (SELECT count(*) FROM (
            SELECT journal_id FROM public.ledger_entries
            GROUP BY journal_id HAVING count(*) < 2 OR sum(atoms) <> 0
          ) bad) AS unbalanced_journals,
          (SELECT count(*) FROM public.wallet_lots
            WHERE issued_atoms <> available_atoms + reserved_atoms + spent_atoms + expired_atoms + adjusted_atoms) +
          (SELECT count(*) FROM wallet_allocations WHERE lot_id IS NULL OR reserved IS NULL) +
          (SELECT count(*) FROM public.wallet_leases l
            LEFT JOIN wallet_allocation_totals t ON t.lease_id = l.id
            WHERE (l.state = 'ACTIVE' AND l.remaining_atoms <> coalesce(t.reserved, 0))
              OR (l.state <> 'ACTIVE' AND (l.remaining_atoms <> 0 OR l.spent_atoms <> 0))) +
          (SELECT count(*) FROM public.wallet_lots lot
            FULL OUTER JOIN wallet_lot_reservations r ON lot.id = r.lot_id AND lot.wallet_id = r.wallet_id
            WHERE lot.id IS NULL OR lot.reserved_atoms <> coalesce(r.reserved, 0)) AS broken_lots,
          (SELECT count(*) FROM public.wallets w
            LEFT JOIN (
              SELECT wallet_id, sum(available_atoms) AS avail, sum(reserved_atoms) AS res,
                sum(spent_atoms) AS spent, sum(expired_atoms) AS exp
              FROM public.wallet_lots GROUP BY wallet_id
            ) l ON l.wallet_id = w.id
            WHERE w.available_atoms <> coalesce(l.avail, 0)
               OR w.reserved_atoms <> coalesce(l.res, 0)
               OR w.spent_atoms <> coalesce(l.spent, 0)
               OR w.expired_atoms <> coalesce(l.exp, 0)) AS wallet_mismatches,
          (SELECT count(*) FROM public.wallets w
            LEFT JOIN wallet_claims c ON c.wallet_id = w.id
            LEFT JOIN wallet_grants g ON g.wallet_id = w.id
            WHERE w.reserved_atoms <> coalesce(c.reserved, 0) + coalesce(g.reserved, 0)
               OR w.credit_reserved_atoms <> coalesce(c.credit, 0)) +
          (SELECT count(*) FROM open_holds h
            LEFT JOIN wallet_allocation_totals t ON t.request_id = h.request_id
            WHERE h.wallet_lease_id IS NULL AND h.held_atoms - h.credit_atoms <> coalesce(t.reserved, 0)) +
          (SELECT count(*) FROM public.supplier_cells s
            FULL OUTER JOIN supplier_claims c USING (account_id, currency, cell)
            FULL OUTER JOIN supplier_grants g USING (account_id, currency, cell)
            FULL OUTER JOIN (
              SELECT account_id, currency, cell, held_atoms, invalid_claims FROM public.direct_supplier_totals
              WHERE held_atoms <> 0 OR invalid_claims <> 0
            ) d USING (account_id, currency, cell)
            WHERE s.account_id IS NULL OR c.invalid_amount OR d.invalid_claims <> 0
               OR coalesce(d.held_atoms, 0) <> coalesce(c.reserved, 0)
               OR s.reserved_atoms <> coalesce(c.reserved, 0) + coalesce(g.reserved, 0)) +
          (SELECT count(DISTINCT request_id) FROM supplier_attempts
            WHERE (supplier_lease_id IS NULL
                AND (NOT pending OR account_id IS NULL OR currency IS NULL OR cell IS NULL))
              OR (supplier_lease_id IS NOT NULL AND NOT open_hold)) +
          (SELECT count(*) FROM open_holds h
            LEFT JOIN public.wallets wallet ON wallet.id = h.wallet_id
            LEFT JOIN public.api_key_leases kl ON kl.id = h.api_key_lease_id
            LEFT JOIN public.wallet_leases w ON w.id = h.wallet_lease_id
            LEFT JOIN public.supplier_leases s ON s.id = h.supplier_lease_id
            LEFT JOIN supplier_lease_claims c ON c.request_id = h.request_id
            WHERE (h.api_key_lease_id IS NOT NULL AND (
                kl.state IS DISTINCT FROM 'ACTIVE'
                OR kl.api_key_id IS DISTINCT FROM h.api_key_id
                OR kl.billing_account_id IS DISTINCT FROM h.billing_account_id
                OR h.key_reserved_atoms <> 0))
               OR (h.wallet_lease_id IS NOT NULL AND (
                w.state IS DISTINCT FROM 'ACTIVE' OR w.wallet_id IS DISTINCT FROM h.wallet_id
                OR w.currency IS DISTINCT FROM wallet.currency
                OR h.credit_atoms <> 0 OR h.lot_allocations <> '[]'::jsonb))
               OR (h.supplier_lease_id IS NOT NULL AND (
                s.state IS DISTINCT FROM 'ACTIVE' OR c.request_id IS NULL OR c.invalid_attempt))
               OR (h.state = 'HELD'
                AND NOT EXISTS (
                  SELECT 1 FROM supplier_attempts a
                  WHERE a.request_id = h.request_id AND a.active_held
                )
                AND NOT (h.supplier_lease_id IS NULL AND EXISTS (
                  SELECT 1 FROM supplier_attempts a
                  WHERE a.request_id = h.request_id
                    AND (NOT a.pending OR a.account_id IS NULL OR a.currency IS NULL OR a.cell IS NULL)
                )))
               OR (h.state = 'UNKNOWN' AND jsonb_array_length(h.supplier_holds) = 0)
          ) +
          (SELECT count(*) FROM (
            SELECT kl.id
            FROM open_holds h
            JOIN public.api_key_leases kl ON kl.id = h.api_key_lease_id
              AND kl.api_key_id = h.api_key_id
              AND kl.billing_account_id = h.billing_account_id
              AND kl.state = 'ACTIVE'
            GROUP BY kl.id, kl.remaining_atoms
            HAVING sum(h.held_atoms) > kl.remaining_atoms
            UNION ALL
            SELECT w.id
            FROM open_holds h
            JOIN public.wallet_leases w ON w.id = h.wallet_lease_id
              AND w.wallet_id = h.wallet_id AND w.state = 'ACTIVE'
            GROUP BY w.id, w.remaining_atoms
            HAVING sum(h.held_atoms) > w.remaining_atoms
            UNION ALL
            SELECT lease_id FROM supplier_lease_claims
            GROUP BY lease_id, remaining_atoms
            HAVING sum(reserved) > remaining_atoms
          ) overcommitted_leases
          ) +
          (SELECT count(*) FROM public.api_key_leases kl
            WHERE kl.state <> 'ACTIVE' AND (kl.remaining_atoms <> 0 OR kl.spent_atoms <> 0)
          ) +
          (SELECT count(*) FROM public.api_keys k
            LEFT JOIN key_claims kc ON kc.api_key_id = k.id
            LEFT JOIN key_grants kg ON kg.api_key_id = k.id
            WHERE k.reserved_atoms <> coalesce(kc.reserved, 0) + coalesce(kg.reserved, 0)
          ) AS reservation_mismatches,
          (SELECT count(*) FROM public.wallets w
            LEFT JOIN wallet_grants g ON g.wallet_id = w.id
            FULL OUTER JOIN customer_ledger cl ON cl.wallet_id = w.id
            WHERE coalesce(w.available_atoms + w.reserved_atoms - coalesce(g.spent, 0), 0) <> coalesce(cl.lot_avail, 0)
               OR coalesce(w.expired_atoms, 0) <> coalesce(cl.lot_expired, 0)
               OR coalesce(w.debt_atoms, 0) <> coalesce(cl.debt, 0)
          ) AS customer_ledger_mismatches,
          (SELECT count(*) FROM supplier_totals st
            FULL OUTER JOIN supplier_ledger sl
              ON sl.account_id = st.account_id AND sl.currency = st.currency
            WHERE coalesce(st.balance_atoms, 0) <> coalesce(sl.balance_atoms, 0)
               OR coalesce(st.spent_atoms, 0) <> coalesce(sl.spent_atoms, 0)
          ) AS supplier_ledger_mismatches,
          (SELECT count(*) FROM open_holds WHERE state = 'HELD') AS open_holds,
          (SELECT count(*) FROM open_holds WHERE state = 'UNKNOWN') AS unknown_holds
      `;
  const unbalancedJournals = Number(audit!.unbalanced_journals);
  const brokenLots = Number(audit!.broken_lots);
  const walletMismatches = Number(audit!.wallet_mismatches);
  const reservationMismatches = Number(audit!.reservation_mismatches);
  const customerLedgerMismatches = Number(audit!.customer_ledger_mismatches);
  const supplierLedgerMismatches = Number(audit!.supplier_ledger_mismatches);
  return {
    ok:
      unbalancedJournals +
        brokenLots +
        walletMismatches +
        reservationMismatches +
        customerLedgerMismatches +
        supplierLedgerMismatches ===
      0,
    unbalanced_journals: unbalancedJournals,
    broken_lots: brokenLots,
    wallet_mismatches: walletMismatches,
    reservation_mismatches: reservationMismatches,
    customer_ledger_mismatches: customerLedgerMismatches,
    supplier_ledger_mismatches: supplierLedgerMismatches,
    open_holds: Number(audit!.open_holds),
    unknown_holds: Number(audit!.unknown_holds),
  };
}
