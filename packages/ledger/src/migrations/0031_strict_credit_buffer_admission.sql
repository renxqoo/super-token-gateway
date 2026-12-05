DROP FUNCTION public.acquire_leased_holds(
  TEXT, UUID[], UUID[], BOOLEAN,
  UUID[], UUID[], UUID[], UUID[], UUID[], NUMERIC[], NUMERIC[],
  TEXT[], TEXT[], TEXT[], NUMERIC[], TEXT[], UUID[], UUID[], TIMESTAMPTZ[]
);

CREATE FUNCTION public.acquire_leased_holds(
  p_node_id text,
  p_wallet_lease_ids uuid[],
  p_supplier_lease_ids uuid[],
  p_request_ids uuid[],
  p_billing_account_ids uuid[],
  p_wallet_ids uuid[],
  p_api_key_ids uuid[],
  p_pricing_override_ids uuid[],
  p_discount_numerators numeric[],
  p_discount_denominators numeric[],
  p_operations text[],
  p_models text[],
  p_fingerprints text[],
  p_held_atoms numeric[],
  p_supplier_holds text[],
  p_item_wallet_lease_ids uuid[],
  p_item_supplier_lease_ids uuid[],
  p_expires_ats timestamp with time zone[]
) RETURNS uuid[]
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_locked_wl_ids uuid[];
  v_locked_sl_ids uuid[];
  v_now timestamp with time zone;
  v_admitted uuid[];
BEGIN
  IF p_request_ids IS NULL OR cardinality(p_request_ids) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  WITH local_wallet_leases AS MATERIALIZED (
    SELECT l.id, l.wallet_id
    FROM public.wallet_leases l
    WHERE l.id = ANY(p_wallet_lease_ids)
      AND l.node_id = p_node_id
      AND l.state = 'ACTIVE' AND l.expires_at > clock_timestamp()
      AND (l.earliest_lot_expires_at IS NULL OR l.earliest_lot_expires_at > clock_timestamp())
    ORDER BY l.id FOR KEY SHARE OF l
  ), locked_supplier_leases AS MATERIALIZED (
    SELECT l.id
    FROM public.supplier_leases l
    WHERE EXISTS (SELECT 1 FROM local_wallet_leases)
      AND l.id = ANY(p_supplier_lease_ids)
      AND l.node_id = p_node_id
      AND l.state = 'ACTIVE' AND l.expires_at > clock_timestamp()
    ORDER BY l.id FOR KEY SHARE OF l
  ), locked_wallet_leases AS MATERIALIZED (
    SELECT l.id
    FROM local_wallet_leases l
    JOIN public.wallets w ON w.id = l.wallet_id
    WHERE EXISTS (SELECT 1 FROM locked_supplier_leases)
    ORDER BY w.id, l.id FOR SHARE OF w
  )
  SELECT
    COALESCE(ARRAY(SELECT id FROM locked_wallet_leases), '{}'::uuid[]),
    COALESCE(ARRAY(SELECT id FROM locked_supplier_leases), '{}'::uuid[])
  INTO v_locked_wl_ids, v_locked_sl_ids;

  IF cardinality(v_locked_wl_ids) = 0 OR cardinality(v_locked_sl_ids) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  v_now := clock_timestamp();

  WITH active_wallet_leases AS MATERIALIZED (
    SELECT l.id
    FROM unnest(v_locked_wl_ids) AS acquired(id)
    CROSS JOIN LATERAL (
      SELECT wl.id, wl.wallet_id, wl.state, wl.expires_at, wl.earliest_lot_expires_at
      FROM public.wallet_leases wl
      WHERE wl.id = acquired.id
      LIMIT 1
    ) l
    JOIN public.wallets w ON w.id = l.wallet_id
    WHERE l.state = 'ACTIVE' AND l.expires_at > v_now
      AND (l.earliest_lot_expires_at IS NULL OR l.earliest_lot_expires_at > v_now)
      AND w.freeze_reason IS NULL
      AND w.debt_atoms = 0
  ), active_supplier_leases AS MATERIALIZED (
    SELECT l.id
    FROM public.supplier_leases l
    JOIN public.upstream_accounts a ON a.id = l.account_id
    WHERE l.id = ANY(v_locked_sl_ids)
      AND l.state = 'ACTIVE' AND l.expires_at > v_now AND a.state = 'ACTIVE'
  ), ins AS (
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, api_key_id, key_reserved_atoms,
      pricing_override_id, discount_numerator, discount_denominator,
      operation, model, idempotency_key, fingerprint,
      held_atoms, credit_atoms, lot_allocations, supplier_holds, wallet_lease_id, supplier_lease_id, state, expires_at
    )
    SELECT
      u.request_id, u.billing_account_id, u.wallet_id, u.api_key_id, 0,
      u.pricing_override_id, u.discount_numerator, u.discount_denominator,
      u.operation, u.model, NULL, u.fingerprint,
      u.held_atoms, 0, '[]'::jsonb, u.supplier_holds::jsonb, u.wallet_lease_id, u.supplier_lease_id, 'HELD', u.expires_at
    FROM unnest(
      p_request_ids,
      p_billing_account_ids,
      p_wallet_ids,
      p_api_key_ids,
      p_pricing_override_ids,
      p_discount_numerators,
      p_discount_denominators,
      p_operations,
      p_models,
      p_fingerprints,
      p_held_atoms,
      p_supplier_holds,
      p_item_wallet_lease_ids,
      p_item_supplier_lease_ids,
      p_expires_ats
    ) AS u(
      request_id,
      billing_account_id,
      wallet_id,
      api_key_id,
      pricing_override_id,
      discount_numerator,
      discount_denominator,
      operation,
      model,
      fingerprint,
      held_atoms,
      supplier_holds,
      wallet_lease_id,
      supplier_lease_id,
      expires_at
    )
    JOIN active_wallet_leases awl ON awl.id = u.wallet_lease_id
    JOIN active_supplier_leases asl ON asl.id = u.supplier_lease_id
    RETURNING request_id
  )
  SELECT COALESCE(array_agg(request_id), '{}'::uuid[])
  INTO v_admitted
  FROM ins;

  RETURN COALESCE(v_admitted, '{}'::uuid[]);
END;
$$;

REVOKE EXECUTE ON FUNCTION public.acquire_leased_holds(
  TEXT, UUID[], UUID[],
  UUID[], UUID[], UUID[], UUID[], UUID[], NUMERIC[], NUMERIC[],
  TEXT[], TEXT[], TEXT[], NUMERIC[], TEXT[], UUID[], UUID[], TIMESTAMPTZ[]
) FROM PUBLIC;

DO $$
BEGIN
  IF to_regrole('stg_data') IS NOT NULL THEN
    GRANT EXECUTE ON FUNCTION public.acquire_leased_holds(
  TEXT, UUID[], UUID[],
  UUID[], UUID[], UUID[], UUID[], UUID[], NUMERIC[], NUMERIC[],
  TEXT[], TEXT[], TEXT[], NUMERIC[], TEXT[], UUID[], UUID[], TIMESTAMPTZ[]
    ) TO stg_data;
  END IF;
END;
$$;
