CREATE FUNCTION public.funded_leased_settlements(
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
        AND lot.reserved_atoms >= r.remaining + r.spent
        AND (r.remaining = 0 OR lot.expires_at IS NULL OR lot.expires_at > p_at)) AS funded
    FROM wallet_requirements r
    LEFT JOIN public.wallet_lots lot ON lot.id = r.lot_id AND lot.wallet_id = r.wallet_id
    GROUP BY r.lease_id
  )
  SELECT r.request_id
  FROM requested r
  JOIN public.billing_holds h ON h.request_id = r.request_id AND h.wallet_id = r.wallet_id
    AND h.wallet_lease_id = r.wallet_lease_id AND h.supplier_lease_id = r.supplier_lease_id
  JOIN wallet_leases wl ON wl.id = r.wallet_lease_id AND wl.wallet_id = h.wallet_id
  JOIN public.wallets w ON w.id = wl.wallet_id AND w.currency = wl.currency
    AND w.billing_account_id = h.billing_account_id
  LEFT JOIN wallet_backing b ON b.lease_id = wl.id
  JOIN public.supplier_leases sl ON sl.id = r.supplier_lease_id
  JOIN public.supplier_cells sc ON sc.account_id = sl.account_id AND sc.currency = sl.currency AND sc.cell = sl.cell
  CROSS JOIN LATERAL (
    SELECT count(*) AS live, count(*) FILTER (
      WHERE attempt->>'state' = 'HELD' AND attempt->>'attempt_id' = r.attempt_id::text
        AND lower(attempt->>'account_id') = sl.account_id::text
        AND attempt->>'currency' = sl.currency AND attempt->>'cell' = sl.cell::text
        AND CASE WHEN jsonb_typeof(attempt->'held_atoms') = 'string'
            AND attempt->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (attempt->>'held_atoms')::numeric BETWEEN r.supplier_atoms AND sl.remaining_atoms
          ELSE false END
    ) AS matched
    FROM jsonb_array_elements(h.supplier_holds) attempt WHERE attempt->>'state' IN ('HELD', 'UNKNOWN')
  ) supplier
  WHERE h.state = 'HELD' AND h.credit_atoms = 0 AND h.key_reserved_atoms = 0
    AND r.customer_atoms BETWEEN 0 AND h.held_atoms AND h.held_atoms <= wl.remaining_atoms
    AND w.reserved_atoms >= wl.remaining_atoms + wl.spent_atoms
    AND COALESCE(b.remaining, 0) = wl.remaining_atoms AND b.funded IS DISTINCT FROM false
    AND sl.state = 'ACTIVE' AND sl.expires_at > p_at AND r.supplier_atoms >= 0
    AND sc.reserved_atoms >= sl.remaining_atoms + sl.spent_atoms
    AND supplier.live = 1 AND supplier.matched = 1
$$;

REVOKE ALL ON FUNCTION public.funded_leased_settlements(uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[], timestamptz) FROM PUBLIC;

DO $migration$
DECLARE
  definition text;
  guarded text;
  needle text := '  SELECT
    COALESCE(bool_or(w.debt_atoms > 0), false),';
BEGIN
  SELECT pg_get_functiondef('public.commit_leased_batch(
    uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],uuid[],
    uuid[],uuid[],uuid[],text[],text[],text[],uuid[],uuid[],text[],text[],numeric[],
    numeric[],text[],text[],text[],timestamptz,timestamptz,timestamptz
  )'::regprocedure) INTO definition;

  guarded := replace(definition,
    '(wl.lot_allocations->0->>''lot_id'')::uuid AS lot_id,',
    'CASE WHEN wl.lot_allocations->0->>''lot_id'' ~ ''^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$''
      THEN (wl.lot_allocations->0->>''lot_id'')::uuid END AS lot_id,');
  guarded := replace(guarded,
    'COALESCE((wl.lot_allocations->0->>''amount_atoms'')::numeric, 0) AS lot_amount,',
    'CASE WHEN jsonb_typeof(wl.lot_allocations->0->''amount_atoms'') = ''string''
        AND wl.lot_allocations->0->>''amount_atoms'' ~ ''^(0|[1-9][0-9]{0,37})$''
      THEN (wl.lot_allocations->0->>''amount_atoms'')::numeric ELSE 0 END AS lot_amount,');
  guarded := replace(guarded, needle, '  IF (SELECT count(*) FROM public.funded_leased_settlements(
    p_request_ids, p_wallet_ids, p_wallet_lease_ids, p_supplier_lease_ids,
    p_selected_attempt_ids, p_customer_atoms, p_supplier_atoms, clock_timestamp()
  )) <> v_item_count THEN
    RETURN jsonb_build_object(''fast'', false);
  END IF;

' || needle);

  IF strpos(guarded, 'FROM public.funded_leased_settlements(') = 0
    OR strpos(guarded, 'CASE WHEN wl.lot_allocations->0->>''lot_id'' ~') = 0
    OR strpos(guarded, 'CASE WHEN jsonb_typeof(wl.lot_allocations->0->''amount_atoms'')') = 0
  THEN
    RAISE EXCEPTION 'Cannot install leased settlement funding check';
  END IF;
  EXECUTE guarded;
  IF to_regrole('stg_data') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.funded_leased_settlements(uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[], timestamptz) TO stg_data;
  END IF;
END
$migration$;
