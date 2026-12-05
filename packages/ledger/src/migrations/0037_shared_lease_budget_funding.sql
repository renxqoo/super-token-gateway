SET LOCAL statement_timeout = '15min';

CREATE INDEX billing_holds_open_wallet_lease_idx
  ON public.billing_holds (wallet_lease_id)
  WHERE wallet_lease_id IS NOT NULL AND state IN ('HELD', 'UNKNOWN');

CREATE INDEX billing_holds_open_direct_wallet_idx
  ON public.billing_holds (wallet_id)
  WHERE wallet_lease_id IS NULL AND state IN ('HELD', 'UNKNOWN');

CREATE OR REPLACE FUNCTION public.funded_leased_settlements(
  p_request_ids uuid[], p_wallet_ids uuid[], p_wallet_lease_ids uuid[], p_supplier_lease_ids uuid[],
  p_attempt_ids uuid[], p_customer_atoms numeric[], p_supplier_atoms numeric[], p_at timestamptz
) RETURNS TABLE (request_id uuid)
LANGUAGE sql STABLE
SET search_path TO pg_catalog, public
AS $$
  WITH requested AS (
    SELECT * FROM unnest(p_request_ids, p_wallet_ids, p_wallet_lease_ids, p_supplier_lease_ids,
      p_attempt_ids, p_customer_atoms, p_supplier_atoms)
    AS r(request_id, wallet_id, wallet_lease_id, supplier_lease_id, attempt_id, customer_atoms, supplier_atoms)
  ), wallet_leases AS MATERIALIZED (
    SELECT id, wallet_id, currency, remaining_atoms, spent_atoms, spent_lot_id, expires_at, lot_allocations
    FROM public.wallet_leases WHERE id = ANY(p_wallet_lease_ids) AND state = 'ACTIVE' AND expires_at > p_at
  ), wallet_scopes AS (
    SELECT DISTINCT wallet_id FROM wallet_leases
  ), wallet_all_leases AS MATERIALIZED (
    SELECT id, wallet_id, remaining_atoms, spent_atoms, spent_lot_id, lot_allocations
    FROM public.wallet_leases
    WHERE wallet_id IN (SELECT wallet_id FROM wallet_scopes) AND state = 'ACTIVE'
  ), wallet_direct_holds AS MATERIALIZED (
    SELECT wallet_id, held_atoms, credit_atoms, lot_allocations
    FROM public.billing_holds
    WHERE wallet_id IN (SELECT wallet_id FROM wallet_scopes)
      AND wallet_lease_id IS NULL AND state IN ('HELD', 'UNKNOWN')
  ), wallet_all_allocs AS (
    SELECT l.wallet_id, l.id AS lease_id,
      CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (entry->>'lot_id')::uuid END AS lot_id,
      CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string' AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (entry->>'amount_atoms')::numeric END AS atoms
    FROM wallet_all_leases l CROSS JOIN LATERAL jsonb_array_elements(l.lot_allocations) entry
    UNION ALL
    SELECT l.wallet_id, NULL::uuid AS lease_id, l.spent_lot_id AS lot_id, l.spent_atoms AS atoms
    FROM wallet_all_leases l WHERE l.spent_atoms > 0 AND l.spent_lot_id IS NOT NULL
    UNION ALL
    SELECT h.wallet_id, NULL::uuid AS lease_id,
      CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (entry->>'lot_id')::uuid END AS lot_id,
      CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string' AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (entry->>'amount_atoms')::numeric END AS atoms
    FROM wallet_direct_holds h CROSS JOIN LATERAL jsonb_array_elements(h.lot_allocations) entry
  ), wallet_lease_alloc_sums AS (
    SELECT l.id AS lease_id, l.wallet_id, l.remaining_atoms,
      coalesce(sum(a.atoms) FILTER (WHERE a.lot_id IS NOT NULL AND a.atoms IS NOT NULL), 0) AS alloc_sum
    FROM wallet_all_leases l
    LEFT JOIN wallet_all_allocs a ON a.lease_id = l.id
    GROUP BY l.id, l.wallet_id, l.remaining_atoms
  ), wallet_lot_obligations AS (
    SELECT wallet_id, lot_id, sum(atoms) AS required_atoms
    FROM wallet_all_allocs
    WHERE lot_id IS NOT NULL AND atoms IS NOT NULL
    GROUP BY wallet_id, lot_id
  ), wallet_obligations AS (
    SELECT s.wallet_id,
      coalesce((SELECT sum(l.remaining_atoms + l.spent_atoms) FROM wallet_all_leases l WHERE l.wallet_id = s.wallet_id), 0)
        + coalesce((SELECT sum(h.held_atoms - h.credit_atoms) FROM wallet_direct_holds h WHERE h.wallet_id = s.wallet_id), 0) AS required_reserved,
      coalesce((SELECT sum(h.credit_atoms) FROM wallet_direct_holds h WHERE h.wallet_id = s.wallet_id), 0) AS required_credit,
      EXISTS (SELECT 1 FROM wallet_all_leases l WHERE l.wallet_id = s.wallet_id AND l.spent_atoms > 0 AND l.spent_lot_id IS NULL)
        OR EXISTS (SELECT 1 FROM wallet_lease_alloc_sums ls WHERE ls.wallet_id = s.wallet_id AND ls.alloc_sum <> ls.remaining_atoms)
        OR EXISTS (SELECT 1 FROM wallet_all_allocs a WHERE a.wallet_id = s.wallet_id AND (a.lot_id IS NULL OR a.atoms IS NULL)) AS invalid
    FROM wallet_scopes s
  ), wallet_sources AS (
    SELECT wl.id AS lease_id, wl.wallet_id,
      CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (entry->>'lot_id')::uuid END AS lot_id,
      CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string' AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (entry->>'amount_atoms')::numeric END AS remaining,
      0::numeric AS spent
    FROM wallet_leases wl CROSS JOIN LATERAL jsonb_array_elements(wl.lot_allocations) entry
    UNION ALL
    SELECT id, wallet_id, spent_lot_id, 0, spent_atoms FROM wallet_leases WHERE spent_atoms > 0
  ), wallet_requirements AS (
    SELECT lease_id, wallet_id, lot_id, sum(remaining) AS remaining, sum(spent) AS spent,
      bool_or(remaining IS NULL) AS malformed
    FROM wallet_sources GROUP BY lease_id, wallet_id, lot_id
  ), wallet_backing AS (
    SELECT r.lease_id, sum(r.remaining) AS remaining,
      bool_and(lot.id IS NOT NULL AND NOT r.malformed
        AND lot.reserved_atoms >= greatest(r.remaining + r.spent, coalesce(lo.required_atoms, 0))
        AND (r.remaining = 0 OR lot.expires_at IS NULL OR lot.expires_at > p_at)) AS funded
    FROM wallet_requirements r
    LEFT JOIN public.wallet_lots lot ON lot.id = r.lot_id AND lot.wallet_id = r.wallet_id
    LEFT JOIN wallet_lot_obligations lo ON lo.wallet_id = r.wallet_id AND lo.lot_id = r.lot_id
    GROUP BY r.lease_id
  ), wallet_lease_claims AS (
    SELECT wl.id AS lease_id,
      coalesce(sum(oh.held_atoms), 0) AS claimed_atoms,
      coalesce(bool_and(oh.wallet_id = wl.wallet_id AND oh.credit_atoms = 0), true) AS valid_claims
    FROM wallet_leases wl
    LEFT JOIN public.billing_holds oh
      ON oh.wallet_lease_id = wl.id AND oh.state IN ('HELD', 'UNKNOWN')
    GROUP BY wl.id
  ), supplier_leases AS MATERIALIZED (
    SELECT id, account_id, currency, cell, remaining_atoms, spent_atoms, expires_at
    FROM public.supplier_leases
    WHERE id = ANY(p_supplier_lease_ids) AND state = 'ACTIVE' AND expires_at > p_at
  ), supplier_funding AS MATERIALIZED (
    SELECT c.account_id, c.currency, c.cell, c.reserved_atoms,
      obligations.leased_atoms + direct.atoms AS required_atoms
    FROM public.supplier_cells c JOIN (
      SELECT DISTINCT account_id, currency, cell FROM supplier_leases
    ) scopes USING (account_id, currency, cell)
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(l.remaining_atoms + l.spent_atoms), 0) AS leased_atoms
      FROM public.supplier_leases l
      WHERE l.account_id = c.account_id AND l.currency = c.currency AND l.cell = c.cell AND l.state = 'ACTIVE'
    ) obligations
    CROSS JOIN LATERAL (
      SELECT CASE WHEN count(*) = count(claim.atoms) THEN coalesce(sum(claim.atoms), 0) END AS atoms
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS entry
      CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(entry->'held_atoms') = 'string'
        AND entry->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$' THEN (entry->>'held_atoms')::numeric END AS atoms) claim
      WHERE h.supplier_lease_id IS NULL
        AND (h.supplier_holds @> '[{"state":"HELD"}]'::jsonb OR h.supplier_holds @> '[{"state":"UNKNOWN"}]'::jsonb)
        AND (lower(jsonb_path_query_array(h.supplier_holds,
              '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb
              @> jsonb_build_array(c.account_id::text, lower(c.currency), c.cell)
          OR lower(jsonb_path_query_array(h.supplier_holds,
              '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb
              @> jsonb_build_array(c.account_id::text, lower(c.currency), c.cell::text))
        AND entry->>'state' IN ('HELD', 'UNKNOWN') AND lower(entry->>'account_id') = c.account_id::text
        AND entry->>'currency' = c.currency AND entry->'cell' IN (to_jsonb(c.cell), to_jsonb(c.cell::text))
    ) direct
  ), supplier_lease_hold_claims AS (
    SELECT sl.id AS lease_id, oh.request_id, oh.state AS hold_state,
      count(*) FILTER (WHERE attempt->>'state' IN ('HELD', 'UNKNOWN')) AS live,
      count(*) FILTER (WHERE attempt->>'state' = 'HELD') AS active_held,
      coalesce(bool_and(coalesce(attempt->>'state' IN ('HELD', 'UNKNOWN', 'SETTLED', 'RELEASED'), false)), false) AS known_attempts,
      coalesce(bool_and(
        CASE WHEN attempt->>'state' IN ('HELD', 'UNKNOWN') THEN
          coalesce(
            lower(attempt->>'account_id') = sl.account_id::text
            AND attempt->>'currency' = sl.currency
            AND attempt->'cell' IN (to_jsonb(sl.cell), to_jsonb(sl.cell::text))
            AND jsonb_typeof(attempt->'held_atoms') = 'string'
            AND attempt->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$',
            false
          )
        ELSE true END
      ), true) AS valid_pending,
      coalesce(sum(
        CASE WHEN attempt->>'state' IN ('HELD', 'UNKNOWN')
          AND jsonb_typeof(attempt->'held_atoms') = 'string'
          AND attempt->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (attempt->>'held_atoms')::numeric ELSE 0 END
      ), 0) AS claimed_atoms
    FROM supplier_leases sl
    JOIN public.billing_holds oh
      ON oh.supplier_lease_id = sl.id AND oh.state IN ('HELD', 'UNKNOWN')
    LEFT JOIN LATERAL jsonb_array_elements(oh.supplier_holds) AS attempt ON true
    GROUP BY sl.id, oh.request_id, oh.state
  ), supplier_lease_claims AS (
    SELECT sl.id AS lease_id,
      coalesce(sum(c.claimed_atoms), 0) AS claimed_atoms,
      coalesce(bool_and(
        c.live > 0 AND (c.hold_state = 'UNKNOWN' OR c.active_held > 0) AND c.known_attempts AND c.valid_pending
      ), true) AS valid_claims
    FROM supplier_leases sl
    LEFT JOIN supplier_lease_hold_claims c ON c.lease_id = sl.id
    GROUP BY sl.id
  )
  SELECT r.request_id
  FROM requested r
  JOIN public.billing_holds h ON h.request_id = r.request_id AND h.wallet_id = r.wallet_id
    AND h.wallet_lease_id = r.wallet_lease_id AND h.supplier_lease_id = r.supplier_lease_id
  JOIN wallet_leases wl ON wl.id = r.wallet_lease_id AND wl.wallet_id = h.wallet_id
  JOIN public.wallets w ON w.id = wl.wallet_id AND w.currency = wl.currency
    AND w.billing_account_id = h.billing_account_id
  JOIN wallet_obligations wo ON wo.wallet_id = wl.wallet_id
  LEFT JOIN wallet_backing b ON b.lease_id = wl.id
  JOIN wallet_lease_claims wlc ON wlc.lease_id = wl.id
  JOIN supplier_leases sl ON sl.id = r.supplier_lease_id
  JOIN supplier_funding sc ON sc.account_id = sl.account_id AND sc.currency = sl.currency AND sc.cell = sl.cell
  JOIN supplier_lease_claims slc ON slc.lease_id = sl.id
  CROSS JOIN LATERAL (
    SELECT count(*) FILTER (WHERE attempt->>'state' IN ('HELD', 'UNKNOWN')) AS live,
      bool_and(coalesce(attempt->>'state' IN ('HELD', 'UNKNOWN', 'SETTLED', 'RELEASED'), false)) AS known_attempts,
      count(*) FILTER (
        WHERE attempt->>'state' = 'HELD' AND lower(attempt->>'attempt_id') = r.attempt_id::text
          AND lower(attempt->>'account_id') = sl.account_id::text
          AND attempt->>'currency' = sl.currency
          AND attempt->'cell' IN (to_jsonb(sl.cell), to_jsonb(sl.cell::text))
          AND CASE WHEN jsonb_typeof(attempt->'held_atoms') = 'string'
              AND attempt->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
            THEN (attempt->>'held_atoms')::numeric BETWEEN r.supplier_atoms AND sl.remaining_atoms
            ELSE false END
      ) AS matched
    FROM jsonb_array_elements(h.supplier_holds) attempt
  ) supplier
  WHERE h.state = 'HELD' AND h.credit_atoms = 0 AND h.key_reserved_atoms = 0
    AND r.customer_atoms BETWEEN 0 AND h.held_atoms AND h.held_atoms <= wl.remaining_atoms
    AND wlc.valid_claims AND wlc.claimed_atoms <= wl.remaining_atoms
    AND NOT wo.invalid
    AND w.reserved_atoms >= greatest(wl.remaining_atoms + wl.spent_atoms, wo.required_reserved)
    AND w.credit_reserved_atoms >= wo.required_credit
    AND COALESCE(b.remaining, 0) = wl.remaining_atoms AND b.funded IS DISTINCT FROM false
    AND r.supplier_atoms >= 0
    AND slc.valid_claims AND slc.claimed_atoms <= sl.remaining_atoms
    AND sc.reserved_atoms >= sc.required_atoms
    AND supplier.live = 1 AND supplier.matched = 1 AND supplier.known_attempts
$$;

DO $migration$
DECLARE
  definition text;
  locked text;
BEGIN
  SELECT pg_get_functiondef('public.commit_leased_batch(
    uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],uuid[],
    uuid[],uuid[],uuid[],text[],text[],text[],uuid[],uuid[],text[],text[],numeric[],
    numeric[],text[],text[],text[],timestamptz,timestamptz,timestamptz
  )'::regprocedure) INTO definition;

  locked := replace(definition,
    'FROM public.wallet_leases wl
    WHERE wl.id = ANY(v_wl_ids)
    ORDER BY wl.id
    FOR NO KEY UPDATE',
    'FROM public.wallet_leases wl
    WHERE wl.id = ANY(v_wl_ids)
    ORDER BY wl.id
    FOR UPDATE');
  locked := replace(locked,
    'FROM public.supplier_leases sl
    WHERE sl.id = ANY(v_sl_ids)
    ORDER BY sl.id
    FOR NO KEY UPDATE',
    'FROM public.supplier_leases sl
    WHERE sl.id = ANY(v_sl_ids)
    ORDER BY sl.id
    FOR UPDATE');

  IF strpos(locked, 'ORDER BY wl.id
    FOR UPDATE') = 0
    OR strpos(locked, 'ORDER BY sl.id
    FOR UPDATE') = 0
  THEN
    RAISE EXCEPTION 'Cannot lock leases exclusively in commit_leased_batch';
  END IF;
  EXECUTE locked;
END
$migration$;
