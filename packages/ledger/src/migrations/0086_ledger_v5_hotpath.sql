ALTER TABLE public.wallet_leases SET (fillfactor = 80);
ALTER TABLE public.supplier_leases SET (fillfactor = 80);
ALTER TABLE public.wallets SET (fillfactor = 80);
ALTER TABLE public.wallet_lots SET (fillfactor = 80);
ALTER TABLE public.supplier_cells SET (fillfactor = 80);

ALTER TABLE public.billing_charges
  ADD COLUMN IF NOT EXISTS observed_basis boolean NOT NULL DEFAULT false;

DROP FUNCTION IF EXISTS public.acquire_leased_holds(
  text, uuid[], uuid[],
  uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[]
);

CREATE OR REPLACE FUNCTION public.acquire_leased_holds(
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
  p_expires_ats timestamp with time zone[],
  p_idempotency_keys text[] DEFAULT NULL
) RETURNS uuid[]
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count integer;
  v_idempotency_keys text[];
  v_wl_ids uuid[];
  v_wl_wallet_ids uuid[];
  v_sl_ids uuid[];
  v_ok_wallet_ids uuid[];
  v_now timestamp with time zone;
  v_admitted uuid[];
BEGIN
  v_item_count := COALESCE(cardinality(p_request_ids), 0);
  IF p_idempotency_keys IS NOT NULL AND cardinality(p_idempotency_keys) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'acquire_leased_holds idempotency key array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF v_item_count = 0 THEN
    RETURN '{}'::uuid[];
  END IF;
  v_idempotency_keys := COALESCE(p_idempotency_keys, array_fill(NULL::text, ARRAY[v_item_count]));

  WITH req AS MATERIALIZED (
    SELECT DISTINCT id
    FROM unnest(p_wallet_lease_ids) AS u(id)
    WHERE id IS NOT NULL
    ORDER BY id
  )
  SELECT
    COALESCE(array_agg(l.id ORDER BY req.id), '{}'::uuid[]),
    COALESCE(array_agg(l.wallet_id ORDER BY req.id), '{}'::uuid[])
  INTO v_wl_ids, v_wl_wallet_ids
  FROM req
  CROSS JOIN LATERAL (
    SELECT wl.id, wl.wallet_id, wl.node_id, wl.state, wl.expires_at, wl.earliest_lot_expires_at
    FROM public.wallet_leases wl
    WHERE wl.id = req.id
    LIMIT 1
    FOR KEY SHARE
  ) l
  WHERE l.node_id = p_node_id
    AND l.state = 'ACTIVE'
    AND l.expires_at > clock_timestamp()
    AND (l.earliest_lot_expires_at IS NULL OR l.earliest_lot_expires_at > clock_timestamp());

  IF cardinality(v_wl_ids) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  WITH req AS MATERIALIZED (
    SELECT DISTINCT id
    FROM unnest(p_supplier_lease_ids) AS u(id)
    WHERE id IS NOT NULL
    ORDER BY id
  )
  SELECT COALESCE(array_agg(l.id ORDER BY req.id), '{}'::uuid[])
  INTO v_sl_ids
  FROM req
  CROSS JOIN LATERAL (
    SELECT sl.id, sl.node_id, sl.state, sl.expires_at
    FROM public.supplier_leases sl
    WHERE sl.id = req.id
    LIMIT 1
    FOR KEY SHARE
  ) l
  WHERE l.node_id = p_node_id
    AND l.state = 'ACTIVE'
    AND l.expires_at > clock_timestamp();

  IF cardinality(v_sl_ids) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  WITH req AS MATERIALIZED (
    SELECT DISTINCT id
    FROM unnest(v_wl_wallet_ids) AS u(id)
    ORDER BY id
  )
  SELECT COALESCE(array_agg(w.id ORDER BY req.id), '{}'::uuid[])
  INTO v_ok_wallet_ids
  FROM req
  CROSS JOIN LATERAL (
    SELECT w0.id, w0.freeze_reason, w0.debt_atoms
    FROM public.wallets w0
    WHERE w0.id = req.id
    LIMIT 1
    FOR SHARE
  ) w
  WHERE w.freeze_reason IS NULL AND w.debt_atoms = 0;

  IF cardinality(v_ok_wallet_ids) = 0 THEN
    RETURN '{}'::uuid[];
  END IF;

  PERFORM pg_advisory_xact_lock(88421211, slot)
  FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_wl_ids) AS t(id) ORDER BY slot) s;
  PERFORM pg_advisory_xact_lock(88421212, slot)
  FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_sl_ids) AS t(id) ORDER BY slot) s;

  v_now := clock_timestamp();

  WITH active_wallet_leases AS MATERIALIZED (
    SELECT wl.id, wl.remaining_atoms
    FROM unnest(v_wl_ids) AS acquired(id)
    CROSS JOIN LATERAL (
      SELECT l.id, l.wallet_id, l.node_id, l.state, l.remaining_atoms, l.expires_at, l.earliest_lot_expires_at
      FROM public.wallet_leases l
      WHERE l.id = acquired.id
      LIMIT 1
    ) wl
    WHERE wl.node_id = p_node_id
      AND wl.state = 'ACTIVE'
      AND wl.expires_at > v_now
      AND (wl.earliest_lot_expires_at IS NULL OR wl.earliest_lot_expires_at > v_now)
      AND wl.wallet_id = ANY(v_ok_wallet_ids)
  ), active_supplier_leases AS MATERIALIZED (
    SELECT sl.id, sl.remaining_atoms
    FROM unnest(v_sl_ids) AS acquired(id)
    CROSS JOIN LATERAL (
      SELECT l.id, l.account_id, l.node_id, l.state, l.remaining_atoms, l.expires_at
      FROM public.supplier_leases l
      WHERE l.id = acquired.id
      LIMIT 1
    ) sl
    CROSS JOIN LATERAL (
      SELECT a.state
      FROM public.upstream_accounts a
      WHERE a.id = sl.account_id
      LIMIT 1
    ) active_acct
    WHERE sl.node_id = p_node_id
      AND sl.state = 'ACTIVE'
      AND sl.expires_at > v_now
      AND active_acct.state = 'ACTIVE'
  ), candidates AS (
    SELECT
      u.request_id,
      u.billing_account_id,
      u.wallet_id,
      u.api_key_id,
      u.pricing_override_id,
      u.discount_numerator,
      u.discount_denominator,
      u.operation,
      u.model,
      u.idempotency_key,
      u.fingerprint,
      u.held_atoms,
      u.supplier_holds,
      u.wallet_lease_id,
      u.supplier_lease_id,
      u.expires_at,
      row_number() OVER (
        PARTITION BY u.request_id
        ORDER BY u.ord
      ) AS req_rank,
      CASE
        WHEN u.idempotency_key IS NULL THEN 1::bigint
        ELSE row_number() OVER (
          PARTITION BY u.billing_account_id, u.operation, u.idempotency_key
          ORDER BY u.ord
        )
      END AS idem_rank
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
      p_expires_ats,
      v_idempotency_keys
    ) WITH ORDINALITY AS u(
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
      expires_at,
      idempotency_key,
      ord
    )
    JOIN active_wallet_leases awl ON awl.id = u.wallet_lease_id
    JOIN active_supplier_leases asl ON asl.id = u.supplier_lease_id
    WHERE u.request_id IS NOT NULL
      AND u.held_atoms IS NOT NULL
      AND u.held_atoms >= 0
  ), eligible AS MATERIALIZED (
    SELECT c.*
    FROM candidates c
    LEFT JOIN LATERAL (
      SELECT 1 AS hit
      FROM public.billing_holds eh
      WHERE eh.request_id = c.request_id
      LIMIT 1
    ) dup_req ON true
    LEFT JOIN LATERAL (
      SELECT 1 AS hit
      FROM public.billing_charges bc
      WHERE bc.request_id = c.request_id
      LIMIT 1
    ) bc_hit ON true
    LEFT JOIN LATERAL (
      SELECT 1 AS hit
      FROM public.billing_holds eh
      WHERE c.idempotency_key IS NOT NULL
        AND eh.billing_account_id = c.billing_account_id
        AND eh.operation = c.operation
        AND eh.idempotency_key = c.idempotency_key
      LIMIT 1
    ) idem_hit ON true
    WHERE c.req_rank = 1
      AND c.idem_rank = 1
      AND dup_req.hit IS NULL
      AND bc_hit.hit IS NULL
      AND idem_hit.hit IS NULL
  ), wl_incoming AS (
    SELECT e.wallet_lease_id AS id, sum(e.held_atoms) AS incoming_atoms
    FROM eligible e
    GROUP BY e.wallet_lease_id
  ), wl_ok AS MATERIALIZED (
    SELECT wi.id
    FROM wl_incoming wi
    JOIN active_wallet_leases awl ON awl.id = wi.id
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(h.held_atoms), 0) AS existing_atoms
      FROM public.billing_holds h
      WHERE h.wallet_lease_id = wi.id
        AND h.wallet_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE oh.existing_atoms + wi.incoming_atoms <= awl.remaining_atoms
  ), wl_eligible AS MATERIALIZED (
    SELECT e.*
    FROM eligible e
    WHERE e.wallet_lease_id IN (SELECT id FROM wl_ok)
  ), sl_incoming AS (
    SELECT
      e.supplier_lease_id AS id,
      COALESCE(sum(
        CASE
          WHEN sub.a IS NULL THEN 0
          WHEN jsonb_typeof(sub.a->'held_atoms') = 'string'
            AND sub.a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (sub.a->>'held_atoms')::numeric
          ELSE asl.remaining_atoms + 1
        END
      ), 0) AS incoming_atoms
    FROM wl_eligible e
    JOIN active_supplier_leases asl ON asl.id = e.supplier_lease_id
    LEFT JOIN LATERAL (
      SELECT elem AS a
      FROM jsonb_array_elements(e.supplier_holds::jsonb) AS elem
      WHERE elem->>'state' IN ('HELD', 'UNKNOWN')
    ) sub ON true
    GROUP BY e.supplier_lease_id
  ), sl_ok AS MATERIALIZED (
    SELECT si.id
    FROM sl_incoming si
    JOIN active_supplier_leases asl ON asl.id = si.id
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(
        CASE
          WHEN jsonb_typeof(a->'held_atoms') = 'string'
            AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (a->>'held_atoms')::numeric
          ELSE asl.remaining_atoms + 1
        END
      ), 0) AS existing_atoms
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS a
      WHERE h.supplier_lease_id = si.id
        AND h.supplier_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
        AND a->>'state' IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE oh.existing_atoms + si.incoming_atoms <= asl.remaining_atoms
  ), ins AS (
    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, api_key_id, key_reserved_atoms,
      pricing_override_id, discount_numerator, discount_denominator,
      operation, model, idempotency_key, fingerprint,
      held_atoms, credit_atoms, lot_allocations, supplier_holds, wallet_lease_id, supplier_lease_id, state, expires_at
    )
    SELECT
      e.request_id, e.billing_account_id, e.wallet_id, e.api_key_id, 0,
      e.pricing_override_id, e.discount_numerator, e.discount_denominator,
      e.operation, e.model, e.idempotency_key, e.fingerprint,
      e.held_atoms, 0, '[]'::jsonb, e.supplier_holds::jsonb, e.wallet_lease_id, e.supplier_lease_id, 'HELD', e.expires_at
    FROM wl_eligible e
    JOIN sl_ok ON sl_ok.id = e.supplier_lease_id
    ON CONFLICT (billing_account_id, operation, idempotency_key)
      WHERE (idempotency_key IS NOT NULL)
      DO NOTHING
    RETURNING request_id
  )
  SELECT COALESCE(array_agg(request_id), '{}'::uuid[])
  INTO v_admitted
  FROM ins;

  RETURN COALESCE(v_admitted, '{}'::uuid[]);
END;
$$;

DROP FUNCTION IF EXISTS public.commit_leased_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamp with time zone, timestamp with time zone, timestamp with time zone
);

CREATE OR REPLACE FUNCTION public.commit_leased_batch(
  p_charge_ids uuid[],
  p_event_ids uuid[],
  p_request_ids uuid[],
  p_billing_account_ids uuid[],
  p_wallet_ids uuid[],
  p_api_key_ids uuid[],
  p_pricing_override_ids uuid[],
  p_discount_numerators numeric[],
  p_discount_denominators numeric[],
  p_wallet_lease_ids uuid[],
  p_supplier_lease_ids uuid[],
  p_selected_attempt_ids uuid[],
  p_channel_ids uuid[],
  p_models text[],
  p_operations text[],
  p_currencies text[],
  p_billing_price_ids uuid[],
  p_cost_version_ids uuid[],
  p_usages text[],
  p_usage_digests text[],
  p_customer_atoms numeric[],
  p_supplier_atoms numeric[],
  p_supplier_currencies text[],
  p_plugin_audits text[],
  p_charge_policies text[],
  p_next_expires_at timestamp with time zone,
  p_renew_threshold timestamp with time zone,
  p_now timestamp with time zone,
  p_coalesce_outbox boolean DEFAULT false,
  p_observed_bases boolean[] DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count INTEGER;
  v_ok_holds INTEGER;
  v_needs_slow BOOLEAN;
  v_observed_bases BOOLEAN[];
  v_wl_exp JSONB;
  v_sl_exp JSONB;
  v_ts_bytes BYTEA;
  v_hold_ctids TID[];
  v_wl_ids UUID[];
  v_wl_needs NUMERIC[];
  v_wl_ctids TID[];
  v_wl_lot_ids UUID[];
  v_wl_lot_amounts NUMERIC[];
  v_wl_lot_exp_ms JSONB[];
  v_sl_ids UUID[];
  v_sl_needs NUMERIC[];
  v_sl_ctids TID[];
  v_sl_accts UUID[];
  v_sl_curs TEXT[];
  v_w_ids UUID[];
  v_w_avail_ids UUID[];
  v_w_avail_atoms NUMERIC[];
  v_ob_event_ids UUID[];
  v_ob_kinds TEXT[];
  v_ob_request_ids UUID[];
  v_ob_account_ids UUID[];
  v_ob_payloads JSONB[];
BEGIN
  IF p_request_ids IS NULL THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb);
  END IF;
  v_item_count := cardinality(p_request_ids);
  IF v_item_count = 0 THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb);
  END IF;
  IF p_observed_bases IS NOT NULL AND cardinality(p_observed_bases) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_batch observed_bases array length mismatch' USING ERRCODE = '2202E';
  END IF;
  v_observed_bases := COALESCE(p_observed_bases, array_fill(false, ARRAY[v_item_count]));

  WITH base AS MATERIALIZED (
    SELECT
      x.request_id,
      x.wallet_id,
      x.wallet_lease_id,
      x.supplier_lease_id,
      x.customer_atoms,
      x.supplier_atoms
    FROM unnest(
      p_request_ids,
      p_wallet_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_customer_atoms,
      p_supplier_atoms
    ) AS x(request_id, wallet_id, wallet_lease_id, supplier_lease_id, customer_atoms, supplier_atoms)
  ),
  wl_agg AS (
    SELECT wallet_lease_id AS id, sum(customer_atoms) AS need
    FROM base
    GROUP BY wallet_lease_id
  ),
  sl_agg AS (
    SELECT supplier_lease_id AS id, sum(supplier_atoms) AS need
    FROM base
    GROUP BY supplier_lease_id
  )
  SELECT
    wl.ids,
    wl.needs,
    sl.ids,
    sl.needs,
    s.w_ids,
    s.needs_slow
  INTO
    v_wl_ids,
    v_wl_needs,
    v_sl_ids,
    v_sl_needs,
    v_w_ids,
    v_needs_slow
  FROM (SELECT array_agg(id ORDER BY id) AS ids, array_agg(need ORDER BY id) AS needs FROM wl_agg) wl
  CROSS JOIN (SELECT array_agg(id ORDER BY id) AS ids, array_agg(need ORDER BY id) AS needs FROM sl_agg) sl
  CROSS JOIN (
    SELECT
      array_agg(DISTINCT b.wallet_id ORDER BY b.wallet_id) AS w_ids,
      (count(DISTINCT b.request_id) <> v_item_count) AS needs_slow
    FROM base b
  ) s;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH req_h AS MATERIALIZED (
    SELECT id FROM unnest(p_request_ids) AS u(id) ORDER BY id
  ), locked AS MATERIALIZED (
    SELECT h.ctid, h.request_id, h.state, h.wallet_lease_id, h.supplier_lease_id, h.key_reserved_atoms, h.supplier_holds
    FROM req_h req
    CROSS JOIN LATERAL (
      SELECT h0.ctid, h0.request_id, h0.state, h0.wallet_lease_id, h0.supplier_lease_id, h0.key_reserved_atoms, h0.supplier_holds
      FROM public.billing_holds h0
      WHERE h0.request_id = req.id
      LIMIT 1
      FOR NO KEY UPDATE
    ) h
  )
  SELECT
    count(*) FILTER (
      WHERE l.state = 'HELD'
        AND l.key_reserved_atoms = 0
        AND l.wallet_lease_id IS NOT DISTINCT FROM u.wallet_lease_id
        AND l.supplier_lease_id IS NOT DISTINCT FROM u.supplier_lease_id
        AND (
          CASE
            WHEN jsonb_array_length(l.supplier_holds) = 1 THEN
              (l.supplier_holds->0->>'state') = 'HELD'
              AND (l.supplier_holds->0->>'attempt_id') = u.selected_attempt_id::text
              AND (l.supplier_holds->0->>'channel_id') = u.channel_id::text
              AND (l.supplier_holds->0->>'currency') = u.supplier_currency
            ELSE
              l.supplier_holds @> jsonb_build_array(jsonb_build_object(
                'attempt_id', u.selected_attempt_id,
                'channel_id', u.channel_id,
                'currency', u.supplier_currency,
                'state', 'HELD'
              ))
          END
        )
    ),
    array_agg(l.ctid)
  INTO v_ok_holds, v_hold_ctids
  FROM unnest(
    p_request_ids,
    p_wallet_lease_ids,
    p_supplier_lease_ids,
    p_selected_attempt_ids,
    p_channel_ids,
    p_supplier_currencies
  ) AS u(request_id, wallet_lease_id, supplier_lease_id, selected_attempt_id, channel_id, supplier_currency)
  JOIN locked l ON l.request_id = u.request_id;

  IF v_ok_holds <> v_item_count THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH locked AS MATERIALIZED (
    SELECT
      wl.ctid,
      wl.id,
      wl.state,
      wl.expires_at,
      wl.earliest_lot_expires_at,
      wl.remaining_atoms,
      wl.spent_lot_id,
      jsonb_array_length(wl.lot_allocations) AS lot_len,
      CASE WHEN wl.lot_allocations->0->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (wl.lot_allocations->0->>'lot_id')::uuid END AS lot_id,
      CASE WHEN jsonb_typeof(wl.lot_allocations->0->'amount_atoms') = 'string'
          AND wl.lot_allocations->0->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (wl.lot_allocations->0->>'amount_atoms')::numeric ELSE 0 END AS lot_amount,
      wl.lot_allocations->0->'expires_at_ms' AS lot_exp_ms
    FROM unnest(v_wl_ids) AS req(id)
    CROSS JOIN LATERAL (
      SELECT
        l.ctid,
        l.id,
        l.state,
        l.expires_at,
        l.earliest_lot_expires_at,
        l.remaining_atoms,
        l.spent_lot_id,
        l.lot_allocations
      FROM public.wallet_leases l
      WHERE l.id = req.id
      LIMIT 1
      FOR UPDATE
    ) wl
  )
  SELECT
    bool_or(
      wl.id IS NULL
      OR wl.state <> 'ACTIVE'
      OR wl.expires_at <= clock_timestamp()
      OR (wl.earliest_lot_expires_at IS NOT NULL AND wl.earliest_lot_expires_at <= clock_timestamp())
      OR req.need > wl.remaining_atoms
      OR (
        req.need > 0 AND (
          wl.lot_len <> 1
          OR wl.lot_id IS NULL
          OR req.need > wl.lot_amount
          OR (wl.spent_lot_id IS NOT NULL AND wl.spent_lot_id <> wl.lot_id)
        )
      )
    ),
    array_agg(wl.ctid ORDER BY req.ord),
    array_agg(wl.lot_id ORDER BY req.ord),
    array_agg(wl.lot_amount ORDER BY req.ord),
    array_agg(wl.lot_exp_ms ORDER BY req.ord)
  INTO v_needs_slow, v_wl_ctids, v_wl_lot_ids, v_wl_lot_amounts, v_wl_lot_exp_ms
  FROM unnest(v_wl_ids, v_wl_needs) WITH ORDINALITY AS req(lid, need, ord)
  LEFT JOIN locked wl ON wl.id = req.lid;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH locked AS MATERIALIZED (
    SELECT sl.ctid, sl.id, sl.state, sl.expires_at, sl.remaining_atoms, sl.account_id, sl.currency
    FROM unnest(v_sl_ids) AS req(id)
    CROSS JOIN LATERAL (
      SELECT l.ctid, l.id, l.state, l.expires_at, l.remaining_atoms, l.account_id, l.currency
      FROM public.supplier_leases l
      WHERE l.id = req.id
      LIMIT 1
      FOR UPDATE
    ) sl
  )
  SELECT
    bool_or(
      sl.id IS NULL
      OR sl.state <> 'ACTIVE'
      OR sl.expires_at <= clock_timestamp()
      OR req.need > sl.remaining_atoms
    ),
    array_agg(sl.ctid ORDER BY req.ord),
    array_agg(sl.account_id ORDER BY req.ord),
    array_agg(sl.currency ORDER BY req.ord)
  INTO v_needs_slow, v_sl_ctids, v_sl_accts, v_sl_curs
  FROM unnest(v_sl_ids, v_sl_needs) WITH ORDINALITY AS req(lid, need, ord)
  LEFT JOIN locked sl ON sl.id = req.lid;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF (SELECT count(*) FROM public.funded_leased_settlements(
    p_request_ids, p_wallet_ids, p_wallet_lease_ids, p_supplier_lease_ids,
    p_selected_attempt_ids, p_customer_atoms, p_supplier_atoms, clock_timestamp()
  )) <> v_item_count THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  SELECT
    COALESCE(bool_or(w.debt_atoms > 0), false),
    COALESCE(array_agg(w.id), '{}'::uuid[]),
    COALESCE(array_agg(w.available_atoms), '{}'::numeric[])
  INTO v_needs_slow, v_w_avail_ids, v_w_avail_atoms
  FROM unnest(v_w_ids) AS req(id)
  CROSS JOIN LATERAL (
    SELECT w0.id, w0.debt_atoms, w0.available_atoms
    FROM public.wallets w0
    WHERE w0.id = req.id
    LIMIT 1
  ) w;

  IF v_needs_slow THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  v_ts_bytes := substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3 FOR 6);

  WITH
    items AS MATERIALIZED (
      SELECT
        u.charge_id,
        u.event_id,
        u.request_id,
        u.billing_account_id,
        u.wallet_id,
        u.api_key_id,
        u.pricing_override_id,
        u.discount_numerator,
        u.discount_denominator,
        u.wallet_lease_id,
        u.selected_attempt_id,
        u.channel_id,
        u.model,
        u.operation,
        u.currency,
        u.billing_price_id,
        u.cost_version_id,
        u.usage::jsonb AS usage,
        u.usage_digest,
        u.customer_atoms,
        u.supplier_atoms,
        u.supplier_currency,
        u.plugin_audit::jsonb AS plugin_audit,
        u.charge_policy,
        COALESCE(u.observed_basis, false) AS observed_basis,
        u.ord,
        wl.lot_id,
        sl.account_id AS supplier_account_id,
        sl.currency AS sl_currency
      FROM unnest(
        p_charge_ids,
        p_event_ids,
        p_request_ids,
        p_billing_account_ids,
        p_wallet_ids,
        p_api_key_ids,
        p_pricing_override_ids,
        p_discount_numerators,
        p_discount_denominators,
        p_wallet_lease_ids,
        p_supplier_lease_ids,
        p_selected_attempt_ids,
        p_channel_ids,
        p_models,
        p_operations,
        p_currencies,
        p_billing_price_ids,
        p_cost_version_ids,
        p_usages,
        p_usage_digests,
        p_customer_atoms,
        p_supplier_atoms,
        p_supplier_currencies,
        p_plugin_audits,
        p_charge_policies,
        v_observed_bases
      ) WITH ORDINALITY AS u(
        charge_id,
        event_id,
        request_id,
        billing_account_id,
        wallet_id,
        api_key_id,
        pricing_override_id,
        discount_numerator,
        discount_denominator,
        wallet_lease_id,
        supplier_lease_id,
        selected_attempt_id,
        channel_id,
        model,
        operation,
        currency,
        billing_price_id,
        cost_version_id,
        usage,
        usage_digest,
        customer_atoms,
        supplier_atoms,
        supplier_currency,
        plugin_audit,
        charge_policy,
        observed_basis,
        ord
      )
      JOIN unnest(v_wl_ids, v_wl_lot_ids) AS wl(id, lot_id) ON wl.id = u.wallet_lease_id
      JOIN unnest(v_sl_ids, v_sl_accts, v_sl_curs) AS sl(id, account_id, currency) ON sl.id = u.supplier_lease_id
    ),
    cust_groups AS MATERIALIZED (
      SELECT
        g.wallet_id,
        g.wallet_lease_id,
        g.currency,
        encode(
          v_ts_bytes || set_byte(substring(g.rnd FROM 7 FOR 10), 0, (get_byte(g.rnd, 6) & 15) | 112),
          'hex'
        )::uuid AS journal_id,
        g.single_req_id,
        g.total_atoms,
        g.lot_id
      FROM (
        SELECT
          wallet_id,
          wallet_lease_id,
          currency,
          uuid_send(gen_random_uuid()) AS rnd,
          CASE WHEN count(*) = 1 THEN min(request_id::text)::uuid ELSE NULL END AS single_req_id,
          sum(customer_atoms) AS total_atoms,
          min(lot_id::text)::uuid AS lot_id
        FROM items
        WHERE customer_atoms > 0
        GROUP BY wallet_id, wallet_lease_id, currency
      ) g
    ),
    sup_groups AS MATERIALIZED (
      SELECT
        g.account_id,
        g.currency,
        encode(
          v_ts_bytes || set_byte(substring(g.rnd FROM 7 FOR 10), 0, (get_byte(g.rnd, 6) & 15) | 112),
          'hex'
        )::uuid AS journal_id,
        g.single_req_id,
        g.single_attempt_id,
        g.total_atoms
      FROM (
        SELECT
          supplier_account_id AS account_id,
          sl_currency AS currency,
          uuid_send(gen_random_uuid()) AS rnd,
          CASE WHEN count(*) = 1 THEN min(request_id::text)::uuid ELSE NULL END AS single_req_id,
          CASE WHEN count(*) = 1 THEN min(selected_attempt_id::text)::uuid ELSE NULL END AS single_attempt_id,
          sum(supplier_atoms) AS total_atoms
        FROM items
        WHERE supplier_atoms > 0
        GROUP BY supplier_account_id, sl_currency
      ) g
    ),
    upd_wl AS (
      UPDATE public.wallet_leases AS l SET
        lot_allocations = CASE
          WHEN req.need = 0 THEN l.lot_allocations
          WHEN req.lot_amount - req.need > 0 THEN jsonb_build_array(
            jsonb_build_object(
              'lot_id', req.lot_id::text,
              'amount_atoms', (req.lot_amount - req.need)::text,
              'expires_at_ms', req.lot_exp_ms
            )
          )
          ELSE '[]'::jsonb
        END,
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        spent_lot_id = CASE
          WHEN req.need > 0 THEN req.lot_id
          ELSE l.spent_lot_id
        END,
        earliest_lot_expires_at = CASE
          WHEN req.need = 0 THEN l.earliest_lot_expires_at
          WHEN req.lot_amount - req.need > 0 THEN l.earliest_lot_expires_at
          ELSE NULL
        END,
        expires_at = CASE
          WHEN l.expires_at > clock_timestamp() AND l.expires_at < clock_timestamp() + (p_renew_threshold - p_now)
            THEN GREATEST(l.expires_at, clock_timestamp() + (p_next_expires_at - p_now))
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_wl_ctids, v_wl_needs, v_wl_lot_ids, v_wl_lot_amounts, v_wl_lot_exp_ms)
        AS req(ctid, need, lot_id, lot_amount, lot_exp_ms)
      WHERE l.ctid = req.ctid
        AND (req.need > 0 OR l.expires_at < clock_timestamp() + (p_renew_threshold - p_now))
      RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_sl AS (
      UPDATE public.supplier_leases AS l SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at > clock_timestamp() AND l.expires_at < clock_timestamp() + (p_renew_threshold - p_now)
            THEN GREATEST(l.expires_at, clock_timestamp() + (p_next_expires_at - p_now))
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_sl_ctids, v_sl_needs) AS req(ctid, need)
      WHERE l.ctid = req.ctid
        AND (req.need > 0 OR l.expires_at < clock_timestamp() + (p_renew_threshold - p_now))
      RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_h AS (
      UPDATE public.billing_holds AS h
      SET state = 'SETTLED', closed_at = now()
      WHERE h.ctid = ANY(v_hold_ctids)
    ),
    ins_ch AS (
      INSERT INTO public.billing_charges (
        id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
        model, operation, currency, billing_price_id, cost_version_id,
        pricing_override_id, discount_numerator, discount_denominator,
        usage, usage_digest,
        customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
        lot_allocations, plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id, observed_basis
      )
      SELECT
        it.charge_id, it.request_id, it.billing_account_id, it.wallet_id, it.api_key_id, it.selected_attempt_id, it.channel_id,
        it.model, it.operation, it.currency, it.billing_price_id, it.cost_version_id,
        it.pricing_override_id, it.discount_numerator, it.discount_denominator,
        it.usage, it.usage_digest,
        it.customer_atoms, it.customer_atoms, 0, it.supplier_atoms, it.supplier_currency,
        CASE
          WHEN it.customer_atoms > 0 THEN jsonb_build_array(
            jsonb_build_object(
              'lot_id', it.lot_id::text,
              'amount_atoms', it.customer_atoms::text,
              'refunded_atoms', '0'
            )
          )
          ELSE '[]'::jsonb
        END,
        it.plugin_audit,
        it.charge_policy,
        'SETTLED',
        CASE WHEN it.customer_atoms > 0 THEN cg.journal_id ELSE NULL END,
        CASE WHEN it.supplier_atoms > 0 THEN sg.journal_id ELSE NULL END,
        it.observed_basis
      FROM items it
      LEFT JOIN cust_groups cg
        ON cg.wallet_id = it.wallet_id
        AND cg.wallet_lease_id = it.wallet_lease_id
        AND cg.currency = it.currency
      LEFT JOIN sup_groups sg ON sg.account_id = it.supplier_account_id AND sg.currency = it.sl_currency
    ),
    ins_le AS (
      INSERT INTO public.ledger_entries (
        journal_id, ordinal, side, entity_id, request_id, reference, kind, currency, account, atoms
      )
      SELECT journal_id, ordinal, side, entity_id, request_id, reference, kind, currency, account, atoms
      FROM (
        SELECT
          cg.journal_id,
          0::smallint AS ordinal,
          'CUSTOMER'::text AS side,
          cg.wallet_id AS entity_id,
          cg.single_req_id AS request_id,
          CASE WHEN cg.single_req_id IS NOT NULL THEN 'settle:' || cg.single_req_id::text ELSE 'settle_batch:' || cg.journal_id::text END AS reference,
          'SETTLE'::text AS kind,
          cg.currency,
          'lot:' || cg.lot_id::text || ':available' AS account,
          -cg.total_atoms AS atoms
        FROM cust_groups cg
        UNION ALL
        SELECT
          cg.journal_id,
          1::smallint,
          'CUSTOMER',
          cg.wallet_id,
          cg.single_req_id,
          CASE WHEN cg.single_req_id IS NOT NULL THEN 'settle:' || cg.single_req_id::text ELSE 'settle_batch:' || cg.journal_id::text END,
          'SETTLE',
          cg.currency,
          'system:revenue',
          cg.total_atoms
        FROM cust_groups cg
        UNION ALL
        SELECT
          sg.journal_id,
          0::smallint,
          'SUPPLIER',
          sg.account_id,
          sg.single_req_id,
          CASE WHEN sg.single_req_id IS NOT NULL THEN 'supplier_cost:' || sg.single_attempt_id::text ELSE 'supplier_cost_batch:' || sg.journal_id::text END,
          'SUPPLIER_COST',
          sg.currency,
          'upstream:available',
          -sg.total_atoms
        FROM sup_groups sg
        UNION ALL
        SELECT
          sg.journal_id,
          1::smallint,
          'SUPPLIER',
          sg.account_id,
          sg.single_req_id,
          CASE WHEN sg.single_req_id IS NOT NULL THEN 'supplier_cost:' || sg.single_attempt_id::text ELSE 'supplier_cost_batch:' || sg.journal_id::text END,
          'SUPPLIER_COST',
          sg.currency,
          'upstream:expense',
          sg.total_atoms
        FROM sup_groups sg
      ) le
      ORDER BY le.journal_id, le.ordinal
    )
  SELECT
    COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_wl), '{}'::jsonb),
    COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_sl), '{}'::jsonb),
    ob.event_ids,
    ob.kinds,
    ob.request_ids,
    ob.account_ids,
    ob.payloads
  INTO v_wl_exp, v_sl_exp, v_ob_event_ids, v_ob_kinds, v_ob_request_ids, v_ob_account_ids, v_ob_payloads
  FROM (
    SELECT
      array_agg(s.event_id ORDER BY s.ord_key) AS event_ids,
      array_agg(s.kind ORDER BY s.ord_key) AS kinds,
      array_agg(s.request_id ORDER BY s.ord_key) AS request_ids,
      array_agg(s.billing_account_id ORDER BY s.ord_key) AS account_ids,
      array_agg(s.payload ORDER BY s.ord_key) AS payloads
    FROM (
      SELECT
        o.ord AS ord_key,
        o.event_id,
        'billing.settled'::text AS kind,
        o.request_id,
        o.billing_account_id,
        jsonb_build_object(
          'charge_id', o.charge_id,
          'request_id', o.request_id,
          'api_key_id', o.api_key_id,
          'attempt_id', o.selected_attempt_id,
          'channel_id', o.channel_id,
          'model', o.model,
          'operation', o.operation,
          'currency', o.currency,
          'pricing_override_id', o.pricing_override_id,
          'usage', o.usage,
          'customer_atoms', o.customer_atoms::text,
          'funded_atoms', o.customer_atoms::text,
          'debt_atoms', '0',
          'supplier_cost_atoms', o.supplier_atoms::text,
          'outcome', 'SETTLED',
          'wallet_available_atoms', COALESCE(wa.available_atoms, 0)::text
        ) AS payload
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
      WHERE NOT COALESCE(p_coalesce_outbox, false)
      UNION ALL
      SELECT
        public.outbox_shard(o.billing_account_id)::bigint AS ord_key,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS billing_account_id,
        jsonb_build_object(
          'version', 1,
          'count', count(*),
          'items', jsonb_agg(
            jsonb_build_object(
              'event_id', o.event_id,
              'charge_id', o.charge_id,
              'request_id', o.request_id,
              'billing_account_id', o.billing_account_id,
              'api_key_id', o.api_key_id,
              'attempt_id', o.selected_attempt_id,
              'channel_id', o.channel_id,
              'model', o.model,
              'operation', o.operation,
              'currency', o.currency,
              'pricing_override_id', o.pricing_override_id,
              'usage', o.usage,
              'customer_atoms', o.customer_atoms::text,
              'funded_atoms', o.customer_atoms::text,
              'debt_atoms', '0',
              'supplier_cost_atoms', o.supplier_atoms::text,
              'outcome', 'SETTLED',
              'wallet_available_atoms', COALESCE(wa.available_atoms, 0)::text
            )
            ORDER BY o.ord
          )
        ) AS payload
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY public.outbox_shard(o.billing_account_id)
    ) s
  ) ob;

  PERFORM public.publish_outbox_batch(
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads
  );

  RETURN jsonb_build_object('fast', true, 'wl_expiries', v_wl_exp, 'sl_expiries', v_sl_exp);
END;
$$;

CREATE OR REPLACE FUNCTION public.commit_leased_fast_batch(
  p_charge_ids uuid[],
  p_event_ids uuid[],
  p_request_ids uuid[],
  p_billing_account_ids uuid[],
  p_wallet_ids uuid[],
  p_api_key_ids uuid[],
  p_pricing_override_ids uuid[],
  p_discount_numerators numeric[],
  p_discount_denominators numeric[],
  p_wallet_lease_ids uuid[],
  p_supplier_lease_ids uuid[],
  p_selected_attempt_ids uuid[],
  p_channel_ids uuid[],
  p_models text[],
  p_operations text[],
  p_currencies text[],
  p_billing_price_ids uuid[],
  p_cost_version_ids uuid[],
  p_usages text[],
  p_usage_digests text[],
  p_customer_atoms numeric[],
  p_supplier_atoms numeric[],
  p_supplier_currencies text[],
  p_plugin_audits text[],
  p_charge_policies text[],
  p_next_expires_at timestamp with time zone,
  p_renew_threshold timestamp with time zone,
  p_now timestamp with time zone,
  p_coalesce_outbox boolean DEFAULT false,
  p_observed_bases boolean[] DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count INTEGER;
  v_needs_slow BOOLEAN;
  v_observed_bases BOOLEAN[];
  v_now TIMESTAMP WITH TIME ZONE;
  v_wl_exp JSONB;
  v_sl_exp JSONB;
  v_ts_bytes BYTEA;
  v_wl_ids UUID[];
  v_wl_needs NUMERIC[];
  v_wl_ctids TID[];
  v_wl_lot_ids UUID[];
  v_wl_lot_amounts NUMERIC[];
  v_wl_lot_exp_ms JSONB[];
  v_wl_wallet_ids UUID[];
  v_wl_curs TEXT[];
  v_wl_rem NUMERIC[];
  v_wl_expires_ats TIMESTAMP WITH TIME ZONE[];
  v_wl_earliest_lot_exps TIMESTAMP WITH TIME ZONE[];
  v_sl_ids UUID[];
  v_sl_needs NUMERIC[];
  v_sl_ctids TID[];
  v_sl_accts UUID[];
  v_sl_curs TEXT[];
  v_sl_rem NUMERIC[];
  v_w_ids UUID[];
  v_w_avail_ids UUID[];
  v_w_avail_atoms NUMERIC[];
  v_w_acct_ids UUID[];
  v_w_curs TEXT[];
  v_ob_event_ids UUID[];
  v_ob_kinds TEXT[];
  v_ob_request_ids UUID[];
  v_ob_account_ids UUID[];
  v_ob_payloads JSONB[];
BEGIN
  IF p_request_ids IS NULL THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb);
  END IF;
  v_item_count := cardinality(p_request_ids);
  IF v_item_count = 0 THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb);
  END IF;
  IF p_observed_bases IS NOT NULL AND cardinality(p_observed_bases) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_fast_batch observed_bases array length mismatch' USING ERRCODE = '2202E';
  END IF;
  v_observed_bases := COALESCE(p_observed_bases, array_fill(false, ARRAY[v_item_count]));

  IF EXISTS (SELECT 1 FROM public.inference_risk_limits) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH base AS MATERIALIZED (
    SELECT
      x.request_id,
      x.wallet_id,
      x.wallet_lease_id,
      x.supplier_lease_id,
      x.customer_atoms,
      x.supplier_atoms
    FROM unnest(
      p_request_ids,
      p_wallet_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_customer_atoms,
      p_supplier_atoms
    ) AS x(request_id, wallet_id, wallet_lease_id, supplier_lease_id, customer_atoms, supplier_atoms)
  ),
  wl_agg AS (
    SELECT wallet_lease_id AS id, sum(customer_atoms) AS need
    FROM base
    GROUP BY wallet_lease_id
  ),
  sl_agg AS (
    SELECT supplier_lease_id AS id, sum(supplier_atoms) AS need
    FROM base
    GROUP BY supplier_lease_id
  )
  SELECT
    wl.ids,
    wl.needs,
    sl.ids,
    sl.needs,
    s.w_ids,
    s.needs_slow
  INTO
    v_wl_ids,
    v_wl_needs,
    v_sl_ids,
    v_sl_needs,
    v_w_ids,
    v_needs_slow
  FROM (SELECT array_agg(id ORDER BY id) AS ids, array_agg(need ORDER BY id) AS needs FROM wl_agg) wl
  CROSS JOIN (SELECT array_agg(id ORDER BY id) AS ids, array_agg(need ORDER BY id) AS needs FROM sl_agg) sl
  CROSS JOIN (
    SELECT
      array_agg(DISTINCT b.wallet_id ORDER BY b.wallet_id) AS w_ids,
      (count(DISTINCT b.request_id) <> v_item_count)
        OR COALESCE(bool_or(b.customer_atoms < 0 OR b.supplier_atoms < 0), false) AS needs_slow
    FROM base b
  ) s;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(p_request_ids) AS u(id)
    CROSS JOIN LATERAL (
      SELECT 1 FROM public.billing_holds h WHERE h.request_id = u.id LIMIT 1
    ) hit
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(p_request_ids) AS u(id)
    CROSS JOIN LATERAL (
      SELECT 1 FROM public.billing_charges c WHERE c.request_id = u.id LIMIT 1
    ) hit
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (SELECT DISTINCT id FROM unnest(p_billing_account_ids) AS u(id)) req
    CROSS JOIN LATERAL (
      SELECT 1 FROM public.enterprise_accounts e WHERE e.billing_account_id = req.id LIMIT 1
    ) hit
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH req_keys AS MATERIALIZED (
    SELECT DISTINCT id
    FROM unnest(p_api_key_ids) AS u(id)
    WHERE id IS NOT NULL
    ORDER BY id
  ), locked_keys AS MATERIALIZED (
    SELECT k.id, k.billing_account_id, k.spend_limit_atoms
    FROM req_keys req
    CROSS JOIN LATERAL (
      SELECT ak.id, ak.billing_account_id, ak.spend_limit_atoms
      FROM public.api_keys ak
      WHERE ak.id = req.id
      LIMIT 1
      FOR SHARE
    ) k
  )
  SELECT EXISTS (
    SELECT 1
    FROM unnest(p_api_key_ids, p_billing_account_ids) AS u(api_key_id, billing_account_id)
    LEFT JOIN locked_keys k ON k.id = u.api_key_id
    WHERE u.api_key_id IS NOT NULL
      AND (
        k.id IS NULL
        OR k.billing_account_id IS DISTINCT FROM u.billing_account_id
        OR k.spend_limit_atoms IS NOT NULL
      )
  ) INTO v_needs_slow;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH locked AS MATERIALIZED (
    SELECT
      wl.ctid,
      wl.id,
      wl.wallet_id,
      wl.currency,
      wl.state,
      wl.expires_at,
      wl.earliest_lot_expires_at,
      wl.remaining_atoms,
      wl.spent_lot_id,
      jsonb_array_length(wl.lot_allocations) AS lot_len,
      CASE WHEN wl.lot_allocations->0->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
        THEN (wl.lot_allocations->0->>'lot_id')::uuid END AS lot_id,
      CASE WHEN jsonb_typeof(wl.lot_allocations->0->'amount_atoms') = 'string'
          AND wl.lot_allocations->0->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
        THEN (wl.lot_allocations->0->>'amount_atoms')::numeric ELSE 0 END AS lot_amount,
      wl.lot_allocations->0->'expires_at_ms' AS lot_exp_ms
    FROM unnest(v_wl_ids) AS req(id)
    CROSS JOIN LATERAL (
      SELECT
        l.ctid,
        l.id,
        l.wallet_id,
        l.currency,
        l.state,
        l.expires_at,
        l.earliest_lot_expires_at,
        l.remaining_atoms,
        l.spent_lot_id,
        l.lot_allocations
      FROM public.wallet_leases l
      WHERE l.id = req.id
      LIMIT 1
      FOR UPDATE
    ) wl
  )
  SELECT
    bool_or(
      wl.id IS NULL
      OR wl.state <> 'ACTIVE'
      OR wl.expires_at <= clock_timestamp()
      OR (wl.earliest_lot_expires_at IS NOT NULL AND wl.earliest_lot_expires_at <= clock_timestamp())
      OR req.need > wl.remaining_atoms
      OR (
        req.need > 0 AND (
          wl.lot_len <> 1
          OR wl.lot_id IS NULL
          OR req.need > wl.lot_amount
          OR wl.lot_amount <> wl.remaining_atoms
          OR (wl.spent_lot_id IS NOT NULL AND wl.spent_lot_id <> wl.lot_id)
        )
      )
    ),
    array_agg(wl.ctid ORDER BY req.ord),
    array_agg(wl.lot_id ORDER BY req.ord),
    array_agg(wl.lot_amount ORDER BY req.ord),
    array_agg(wl.lot_exp_ms ORDER BY req.ord),
    array_agg(wl.wallet_id ORDER BY req.ord),
    array_agg(wl.currency ORDER BY req.ord),
    array_agg(wl.remaining_atoms ORDER BY req.ord),
    array_agg(wl.expires_at ORDER BY req.ord),
    array_agg(wl.earliest_lot_expires_at ORDER BY req.ord)
  INTO
    v_needs_slow,
    v_wl_ctids,
    v_wl_lot_ids,
    v_wl_lot_amounts,
    v_wl_lot_exp_ms,
    v_wl_wallet_ids,
    v_wl_curs,
    v_wl_rem,
    v_wl_expires_ats,
    v_wl_earliest_lot_exps
  FROM unnest(v_wl_ids, v_wl_needs) WITH ORDINALITY AS req(lid, need, ord)
  LEFT JOIN locked wl ON wl.id = req.lid;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH locked AS MATERIALIZED (
    SELECT sl.ctid, sl.id, sl.state, sl.expires_at, sl.remaining_atoms, sl.account_id, sl.currency
    FROM unnest(v_sl_ids) AS req(id)
    CROSS JOIN LATERAL (
      SELECT l.ctid, l.id, l.state, l.expires_at, l.remaining_atoms, l.account_id, l.currency
      FROM public.supplier_leases l
      WHERE l.id = req.id
      LIMIT 1
      FOR UPDATE
    ) sl
  )
  SELECT
    bool_or(
      sl.id IS NULL
      OR sl.state <> 'ACTIVE'
      OR sl.expires_at <= clock_timestamp()
      OR req.need > sl.remaining_atoms
    ),
    array_agg(sl.ctid ORDER BY req.ord),
    array_agg(sl.account_id ORDER BY req.ord),
    array_agg(sl.currency ORDER BY req.ord),
    array_agg(sl.remaining_atoms ORDER BY req.ord)
  INTO v_needs_slow, v_sl_ctids, v_sl_accts, v_sl_curs, v_sl_rem
  FROM unnest(v_sl_ids, v_sl_needs) WITH ORDINALITY AS req(lid, need, ord)
  LEFT JOIN locked sl ON sl.id = req.lid;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  v_now := clock_timestamp();

  IF EXISTS (
    SELECT 1
    FROM unnest(v_wl_expires_ats, v_wl_earliest_lot_exps) AS chk(exp_at, lot_exp_at)
    WHERE chk.exp_at <= v_now OR (chk.lot_exp_at IS NOT NULL AND chk.lot_exp_at <= v_now)
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  SELECT
    (count(*) <> cardinality(v_w_ids))
      OR COALESCE(bool_or(w.freeze_reason IS NOT NULL OR w.debt_atoms > 0 OR w.currency = 'POINTS'), false),
    COALESCE(array_agg(w.id), '{}'::uuid[]),
    COALESCE(array_agg(w.available_atoms), '{}'::numeric[]),
    COALESCE(array_agg(w.billing_account_id), '{}'::uuid[]),
    COALESCE(array_agg(w.currency), '{}'::text[])
  INTO v_needs_slow, v_w_avail_ids, v_w_avail_atoms, v_w_acct_ids, v_w_curs
  FROM unnest(v_w_ids) AS req(id)
  CROSS JOIN LATERAL (
    SELECT w0.id, w0.freeze_reason, w0.debt_atoms, w0.currency, w0.available_atoms, w0.billing_account_id
    FROM public.wallets w0
    WHERE w0.id = req.id
    LIMIT 1
  ) w;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM (SELECT DISTINCT acct_id FROM unnest(v_sl_accts) AS t(acct_id)) req_a
    LEFT JOIN LATERAL (
      SELECT a0.id, a0.state FROM public.upstream_accounts a0 WHERE a0.id = req_a.acct_id LIMIT 1
    ) a ON true
    WHERE a.id IS NULL OR a.state <> 'ACTIVE'
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(
      p_billing_account_ids,
      p_wallet_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_currencies,
      p_supplier_currencies
    ) AS u(billing_account_id, wallet_id, wallet_lease_id, supplier_lease_id, currency, supplier_currency)
    LEFT JOIN unnest(v_wl_ids, v_wl_wallet_ids, v_wl_curs) AS wl(id, wallet_id, currency)
      ON wl.id = u.wallet_lease_id
    LEFT JOIN unnest(v_w_avail_ids, v_w_acct_ids, v_w_curs) AS w(id, billing_account_id, currency)
      ON w.id = u.wallet_id
    LEFT JOIN unnest(v_sl_ids, v_sl_curs) AS sl(id, currency)
      ON sl.id = u.supplier_lease_id
    WHERE wl.wallet_id IS DISTINCT FROM u.wallet_id
      OR wl.currency IS DISTINCT FROM u.currency
      OR w.billing_account_id IS DISTINCT FROM u.billing_account_id
      OR w.currency IS DISTINCT FROM u.currency
      OR sl.currency IS DISTINCT FROM u.supplier_currency
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(v_wl_lot_ids, v_wl_needs) AS req(lot_id, need)
    LEFT JOIN LATERAL (
      SELECT lot0.id, lot0.expires_at FROM public.wallet_lots lot0 WHERE lot0.id = req.lot_id LIMIT 1
    ) lot ON true
    WHERE req.need > 0
      AND (lot.id IS NULL OR (lot.expires_at IS NOT NULL AND lot.expires_at <= v_now))
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(v_wl_ids, v_wl_needs, v_wl_rem) AS req(lid, need, rem)
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(h.held_atoms), 0) AS claimed
      FROM public.billing_holds h
      WHERE h.wallet_lease_id = req.lid
        AND h.wallet_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE oh.claimed + req.need > req.rem
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(v_sl_ids, v_sl_needs, v_sl_rem) AS req(lid, need, rem)
    CROSS JOIN LATERAL (
      SELECT COALESCE(sum(
        CASE
          WHEN jsonb_typeof(a->'held_atoms') = 'string'
            AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (a->>'held_atoms')::numeric
          ELSE req.rem + 1
        END
      ), 0) AS claimed
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS a
      WHERE h.supplier_lease_id = req.lid
        AND h.supplier_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
        AND a->>'state' IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE oh.claimed + req.need > req.rem
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  LOCK TABLE public.billing_holds IN ROW EXCLUSIVE MODE;

  IF EXISTS (SELECT 1 FROM public.inference_risk_limits) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  v_ts_bytes := substring(int8send(floor(extract(epoch FROM clock_timestamp()) * 1000)::bigint) FROM 3 FOR 6);

  WITH
    items AS MATERIALIZED (
      SELECT
        u.charge_id,
        u.event_id,
        u.request_id,
        u.billing_account_id,
        u.wallet_id,
        u.api_key_id,
        u.pricing_override_id,
        u.discount_numerator,
        u.discount_denominator,
        u.wallet_lease_id,
        u.selected_attempt_id,
        u.channel_id,
        u.model,
        u.operation,
        u.currency,
        u.billing_price_id,
        u.cost_version_id,
        u.usage::jsonb AS usage,
        u.usage_digest,
        u.customer_atoms,
        u.supplier_atoms,
        u.supplier_currency,
        u.plugin_audit::jsonb AS plugin_audit,
        u.charge_policy,
        COALESCE(u.observed_basis, false) AS observed_basis,
        u.ord,
        wl.lot_id,
        sl.account_id AS supplier_account_id,
        sl.currency AS sl_currency
      FROM unnest(
        p_charge_ids,
        p_event_ids,
        p_request_ids,
        p_billing_account_ids,
        p_wallet_ids,
        p_api_key_ids,
        p_pricing_override_ids,
        p_discount_numerators,
        p_discount_denominators,
        p_wallet_lease_ids,
        p_supplier_lease_ids,
        p_selected_attempt_ids,
        p_channel_ids,
        p_models,
        p_operations,
        p_currencies,
        p_billing_price_ids,
        p_cost_version_ids,
        p_usages,
        p_usage_digests,
        p_customer_atoms,
        p_supplier_atoms,
        p_supplier_currencies,
        p_plugin_audits,
        p_charge_policies,
        v_observed_bases
      ) WITH ORDINALITY AS u(
        charge_id,
        event_id,
        request_id,
        billing_account_id,
        wallet_id,
        api_key_id,
        pricing_override_id,
        discount_numerator,
        discount_denominator,
        wallet_lease_id,
        supplier_lease_id,
        selected_attempt_id,
        channel_id,
        model,
        operation,
        currency,
        billing_price_id,
        cost_version_id,
        usage,
        usage_digest,
        customer_atoms,
        supplier_atoms,
        supplier_currency,
        plugin_audit,
        charge_policy,
        observed_basis,
        ord
      )
      JOIN unnest(v_wl_ids, v_wl_lot_ids) AS wl(id, lot_id) ON wl.id = u.wallet_lease_id
      JOIN unnest(v_sl_ids, v_sl_accts, v_sl_curs) AS sl(id, account_id, currency) ON sl.id = u.supplier_lease_id
    ),
    cust_groups AS MATERIALIZED (
      SELECT
        g.wallet_id,
        g.wallet_lease_id,
        g.currency,
        encode(
          v_ts_bytes || set_byte(substring(g.rnd FROM 7 FOR 10), 0, (get_byte(g.rnd, 6) & 15) | 112),
          'hex'
        )::uuid AS journal_id,
        g.single_req_id,
        g.total_atoms,
        g.lot_id
      FROM (
        SELECT
          wallet_id,
          wallet_lease_id,
          currency,
          uuid_send(gen_random_uuid()) AS rnd,
          CASE WHEN count(*) = 1 THEN min(request_id::text)::uuid ELSE NULL END AS single_req_id,
          sum(customer_atoms) AS total_atoms,
          min(lot_id::text)::uuid AS lot_id
        FROM items
        WHERE customer_atoms > 0
        GROUP BY wallet_id, wallet_lease_id, currency
      ) g
    ),
    sup_groups AS MATERIALIZED (
      SELECT
        g.account_id,
        g.currency,
        encode(
          v_ts_bytes || set_byte(substring(g.rnd FROM 7 FOR 10), 0, (get_byte(g.rnd, 6) & 15) | 112),
          'hex'
        )::uuid AS journal_id,
        g.single_req_id,
        g.single_attempt_id,
        g.total_atoms
      FROM (
        SELECT
          supplier_account_id AS account_id,
          sl_currency AS currency,
          uuid_send(gen_random_uuid()) AS rnd,
          CASE WHEN count(*) = 1 THEN min(request_id::text)::uuid ELSE NULL END AS single_req_id,
          CASE WHEN count(*) = 1 THEN min(selected_attempt_id::text)::uuid ELSE NULL END AS single_attempt_id,
          sum(supplier_atoms) AS total_atoms
        FROM items
        WHERE supplier_atoms > 0
        GROUP BY supplier_account_id, sl_currency
      ) g
    ),
    upd_wl AS (
      UPDATE public.wallet_leases AS l SET
        lot_allocations = CASE
          WHEN req.need = 0 THEN l.lot_allocations
          WHEN req.lot_amount - req.need > 0 THEN jsonb_build_array(
            jsonb_build_object(
              'lot_id', req.lot_id::text,
              'amount_atoms', (req.lot_amount - req.need)::text,
              'expires_at_ms', req.lot_exp_ms
            )
          )
          ELSE '[]'::jsonb
        END,
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        spent_lot_id = CASE
          WHEN req.need > 0 THEN req.lot_id
          ELSE l.spent_lot_id
        END,
        earliest_lot_expires_at = CASE
          WHEN req.need = 0 THEN l.earliest_lot_expires_at
          WHEN req.lot_amount - req.need > 0 THEN l.earliest_lot_expires_at
          ELSE NULL
        END,
        expires_at = CASE
          WHEN l.expires_at > clock_timestamp() AND l.expires_at < clock_timestamp() + (p_renew_threshold - p_now)
            THEN GREATEST(l.expires_at, clock_timestamp() + (p_next_expires_at - p_now))
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_wl_ctids, v_wl_needs, v_wl_lot_ids, v_wl_lot_amounts, v_wl_lot_exp_ms)
        AS req(ctid, need, lot_id, lot_amount, lot_exp_ms)
      WHERE l.ctid = req.ctid
        AND (req.need > 0 OR l.expires_at < clock_timestamp() + (p_renew_threshold - p_now))
      RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_sl AS (
      UPDATE public.supplier_leases AS l SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at > clock_timestamp() AND l.expires_at < clock_timestamp() + (p_renew_threshold - p_now)
            THEN GREATEST(l.expires_at, clock_timestamp() + (p_next_expires_at - p_now))
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_sl_ctids, v_sl_needs) AS req(ctid, need)
      WHERE l.ctid = req.ctid
        AND (req.need > 0 OR l.expires_at < clock_timestamp() + (p_renew_threshold - p_now))
      RETURNING l.id, (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    ins_ch AS (
      INSERT INTO public.billing_charges (
        id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
        model, operation, currency, billing_price_id, cost_version_id,
        pricing_override_id, discount_numerator, discount_denominator,
        usage, usage_digest,
        customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
        lot_allocations, plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id, observed_basis
      )
      SELECT
        it.charge_id, it.request_id, it.billing_account_id, it.wallet_id, it.api_key_id, it.selected_attempt_id, it.channel_id,
        it.model, it.operation, it.currency, it.billing_price_id, it.cost_version_id,
        it.pricing_override_id, it.discount_numerator, it.discount_denominator,
        it.usage, it.usage_digest,
        it.customer_atoms, it.customer_atoms, 0, it.supplier_atoms, it.supplier_currency,
        CASE
          WHEN it.customer_atoms > 0 THEN jsonb_build_array(
            jsonb_build_object(
              'lot_id', it.lot_id::text,
              'amount_atoms', it.customer_atoms::text,
              'refunded_atoms', '0'
            )
          )
          ELSE '[]'::jsonb
        END,
        it.plugin_audit,
        it.charge_policy,
        'SETTLED',
        CASE WHEN it.customer_atoms > 0 THEN cg.journal_id ELSE NULL END,
        CASE WHEN it.supplier_atoms > 0 THEN sg.journal_id ELSE NULL END,
        it.observed_basis
      FROM items it
      LEFT JOIN cust_groups cg
        ON cg.wallet_id = it.wallet_id
        AND cg.wallet_lease_id = it.wallet_lease_id
        AND cg.currency = it.currency
      LEFT JOIN sup_groups sg ON sg.account_id = it.supplier_account_id AND sg.currency = it.sl_currency
    ),
    ins_le AS (
      INSERT INTO public.ledger_entries (
        journal_id, ordinal, side, entity_id, request_id, reference, kind, currency, account, atoms
      )
      SELECT journal_id, ordinal, side, entity_id, request_id, reference, kind, currency, account, atoms
      FROM (
        SELECT
          cg.journal_id,
          0::smallint AS ordinal,
          'CUSTOMER'::text AS side,
          cg.wallet_id AS entity_id,
          cg.single_req_id AS request_id,
          CASE WHEN cg.single_req_id IS NOT NULL THEN 'settle:' || cg.single_req_id::text ELSE 'settle_batch:' || cg.journal_id::text END AS reference,
          'SETTLE'::text AS kind,
          cg.currency,
          'lot:' || cg.lot_id::text || ':available' AS account,
          -cg.total_atoms AS atoms
        FROM cust_groups cg
        UNION ALL
        SELECT
          cg.journal_id,
          1::smallint,
          'CUSTOMER',
          cg.wallet_id,
          cg.single_req_id,
          CASE WHEN cg.single_req_id IS NOT NULL THEN 'settle:' || cg.single_req_id::text ELSE 'settle_batch:' || cg.journal_id::text END,
          'SETTLE',
          cg.currency,
          'system:revenue',
          cg.total_atoms
        FROM cust_groups cg
        UNION ALL
        SELECT
          sg.journal_id,
          0::smallint,
          'SUPPLIER',
          sg.account_id,
          sg.single_req_id,
          CASE WHEN sg.single_req_id IS NOT NULL THEN 'supplier_cost:' || sg.single_attempt_id::text ELSE 'supplier_cost_batch:' || sg.journal_id::text END,
          'SUPPLIER_COST',
          sg.currency,
          'upstream:available',
          -sg.total_atoms
        FROM sup_groups sg
        UNION ALL
        SELECT
          sg.journal_id,
          1::smallint,
          'SUPPLIER',
          sg.account_id,
          sg.single_req_id,
          CASE WHEN sg.single_req_id IS NOT NULL THEN 'supplier_cost:' || sg.single_attempt_id::text ELSE 'supplier_cost_batch:' || sg.journal_id::text END,
          'SUPPLIER_COST',
          sg.currency,
          'upstream:expense',
          sg.total_atoms
        FROM sup_groups sg
      ) le
      ORDER BY le.journal_id, le.ordinal
    )
  SELECT
    COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_wl), '{}'::jsonb),
    COALESCE((SELECT jsonb_object_agg(id::text, expires_ms) FROM upd_sl), '{}'::jsonb),
    ob.event_ids,
    ob.kinds,
    ob.request_ids,
    ob.account_ids,
    ob.payloads
  INTO v_wl_exp, v_sl_exp, v_ob_event_ids, v_ob_kinds, v_ob_request_ids, v_ob_account_ids, v_ob_payloads
  FROM (
    SELECT
      array_agg(s.event_id ORDER BY s.ord_key) AS event_ids,
      array_agg(s.kind ORDER BY s.ord_key) AS kinds,
      array_agg(s.request_id ORDER BY s.ord_key) AS request_ids,
      array_agg(s.billing_account_id ORDER BY s.ord_key) AS account_ids,
      array_agg(s.payload ORDER BY s.ord_key) AS payloads
    FROM (
      SELECT
        o.ord AS ord_key,
        o.event_id,
        'billing.settled'::text AS kind,
        o.request_id,
        o.billing_account_id,
        jsonb_build_object(
          'charge_id', o.charge_id,
          'request_id', o.request_id,
          'api_key_id', o.api_key_id,
          'attempt_id', o.selected_attempt_id,
          'channel_id', o.channel_id,
          'model', o.model,
          'operation', o.operation,
          'currency', o.currency,
          'pricing_override_id', o.pricing_override_id,
          'usage', o.usage,
          'customer_atoms', o.customer_atoms::text,
          'funded_atoms', o.customer_atoms::text,
          'debt_atoms', '0',
          'supplier_cost_atoms', o.supplier_atoms::text,
          'outcome', 'SETTLED',
          'wallet_available_atoms', COALESCE(wa.available_atoms, 0)::text
        ) AS payload
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
      WHERE NOT COALESCE(p_coalesce_outbox, false)
      UNION ALL
      SELECT
        public.outbox_shard(o.billing_account_id)::bigint AS ord_key,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS billing_account_id,
        jsonb_build_object(
          'version', 1,
          'count', count(*),
          'items', jsonb_agg(
            jsonb_build_object(
              'event_id', o.event_id,
              'charge_id', o.charge_id,
              'request_id', o.request_id,
              'billing_account_id', o.billing_account_id,
              'api_key_id', o.api_key_id,
              'attempt_id', o.selected_attempt_id,
              'channel_id', o.channel_id,
              'model', o.model,
              'operation', o.operation,
              'currency', o.currency,
              'pricing_override_id', o.pricing_override_id,
              'usage', o.usage,
              'customer_atoms', o.customer_atoms::text,
              'funded_atoms', o.customer_atoms::text,
              'debt_atoms', '0',
              'supplier_cost_atoms', o.supplier_atoms::text,
              'outcome', 'SETTLED',
              'wallet_available_atoms', COALESCE(wa.available_atoms, 0)::text
            )
            ORDER BY o.ord
          )
        ) AS payload
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY public.outbox_shard(o.billing_account_id)
    ) s
  ) ob;

  PERFORM public.publish_outbox_batch(
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads
  );

  RETURN jsonb_build_object('fast', true, 'wl_expiries', v_wl_exp, 'sl_expiries', v_sl_exp);
END;
$$;

CREATE OR REPLACE FUNCTION public.prune_ledger_hot_tables(
  p_settled_hold_cutoff timestamp with time zone,
  p_outbox_cutoff timestamp with time zone,
  p_request_log_cutoff timestamp with time zone,
  p_batch_limit integer DEFAULT 5000
) RETURNS jsonb
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_holds integer := 0;
  v_outbox integer := 0;
  v_logs integer := 0;
BEGIN
  IF p_batch_limit IS NULL OR p_batch_limit < 1 OR p_batch_limit > 50000 THEN
    RAISE EXCEPTION 'prune_ledger_hot_tables batch limit must be between 1 and 50000' USING ERRCODE = '22023';
  END IF;
  IF (p_settled_hold_cutoff IS NOT NULL AND p_settled_hold_cutoff > clock_timestamp())
    OR (p_outbox_cutoff IS NOT NULL AND p_outbox_cutoff > clock_timestamp())
    OR (p_request_log_cutoff IS NOT NULL AND p_request_log_cutoff > clock_timestamp())
  THEN
    RAISE EXCEPTION 'Prune cutoff must not be in the future' USING ERRCODE = '22023';
  END IF;

  IF p_settled_hold_cutoff IS NOT NULL THEN
    WITH doomed AS (
      SELECT h.request_id
      FROM public.billing_holds h
      WHERE h.state IN ('SETTLED', 'RELEASED')
        AND h.closed_at IS NOT NULL
        AND h.closed_at < p_settled_hold_cutoff
        AND h.idempotency_key IS NULL
        AND h.key_reserved_atoms = 0
        AND h.delivery_review IS NULL
        AND h.delivery_confirmation_due_at IS NULL
        AND h.delivery_write IS NULL
        AND h.metering_sequence = 0
        AND h.customer_deadline_at IS NULL
        AND h.enterprise_member_id IS NULL
        AND h.customer_overrun_atoms IS NULL
        AND NOT (h.supplier_holds @> '[{"state":"UNKNOWN"}]'::jsonb)
        AND NOT (h.supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb)
        AND NOT (h.supplier_holds @> '[{"overrun":{"state":"REVIEWED"}}]'::jsonb)
        AND NOT (h.supplier_lease_id IS NULL AND h.supplier_holds @> '[{"state":"HELD"}]'::jsonb)
        AND NOT EXISTS (SELECT 1 FROM jsonb_array_elements(h.supplier_holds) a WHERE a ? 'resolution')
        AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_polls p WHERE p.request_id = h.request_id)
        AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_receipts r WHERE r.request_id = h.request_id)
        AND NOT EXISTS (SELECT 1 FROM public.billing_reconciliation_waivers w WHERE w.request_id = h.request_id)
        AND NOT EXISTS (SELECT 1 FROM public.billing_resolutions res WHERE res.request_id = h.request_id)
        AND NOT EXISTS (SELECT 1 FROM public.billing_metering_decisions d WHERE d.request_id = h.request_id)
        AND NOT EXISTS (SELECT 1 FROM public.billing_metering_operations op WHERE op.request_id = h.request_id)
      ORDER BY h.closed_at ASC, h.request_id ASC
      LIMIT p_batch_limit
      FOR UPDATE OF h SKIP LOCKED
    ), deleted AS (
      DELETE FROM public.billing_holds h
      USING doomed d
      WHERE h.request_id = d.request_id
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_holds FROM deleted;
  END IF;

  IF p_outbox_cutoff IS NOT NULL AND EXISTS (SELECT 1 FROM public.outbox_consumer_shards) THEN
    WITH shard_watermarks AS (
      SELECT
        cs.shard,
        min(cs.acked_seq) AS min_acked_seq
      FROM public.outbox_consumer_shards cs
      GROUP BY cs.shard
      HAVING NOT EXISTS (
        SELECT 1
        FROM public.outbox_consumers c
        WHERE NOT EXISTS (
          SELECT 1
          FROM public.outbox_consumer_shards cs2
          WHERE cs2.name = c.name AND cs2.shard = cs.shard
        )
      )
    ), doomed AS (
      SELECT e.seq
      FROM public.outbox_events e
      JOIN shard_watermarks sw ON sw.shard = e.shard
      WHERE e.created_at < p_outbox_cutoff
        AND e.seq <= sw.min_acked_seq
      ORDER BY e.seq ASC
      LIMIT p_batch_limit
      FOR UPDATE OF e SKIP LOCKED
    ), deleted AS (
      DELETE FROM public.outbox_events e
      USING doomed d
      WHERE e.seq = d.seq
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_outbox FROM deleted;
  END IF;

  IF p_request_log_cutoff IS NOT NULL THEN
    WITH doomed AS (
      SELECT l.request_id
      FROM public.inference_request_logs l
      WHERE l.started_at < p_request_log_cutoff
        AND l.status IS NOT NULL
        AND NOT EXISTS (
          SELECT 1 FROM public.billing_holds h
          WHERE h.request_id = l.request_id AND h.state IN ('HELD', 'UNKNOWN')
        )
        AND (
          l.billing_request_id IS NULL
          OR NOT EXISTS (
            SELECT 1 FROM public.billing_holds h
            WHERE h.request_id = l.billing_request_id AND h.state IN ('HELD', 'UNKNOWN')
          )
        )
      ORDER BY l.started_at ASC, l.request_id ASC
      LIMIT p_batch_limit
      FOR UPDATE OF l SKIP LOCKED
    ), deleted AS (
      DELETE FROM public.inference_request_logs l
      USING doomed d
      WHERE l.request_id = d.request_id
      RETURNING 1
    )
    SELECT count(*)::integer INTO v_logs FROM deleted;
  END IF;

  RETURN jsonb_build_object(
    'pruned_holds', COALESCE(v_holds, 0),
    'pruned_outbox', COALESCE(v_outbox, 0),
    'pruned_request_logs', COALESCE(v_logs, 0)
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.open_settled_delivery_review(
  p_request_id uuid,
  p_review jsonb
) RETURNS boolean
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_charge record;
  v_lots jsonb;
  v_inserted uuid;
BEGIN
  IF p_request_id IS NULL
    OR p_review IS NULL
    OR jsonb_typeof(p_review) <> 'object'
    OR COALESCE(p_review->>'reason', '') NOT IN ('UNCONFIRMED', 'NO_OUTPUT')
    OR p_review ? 'decision'
  THEN
    RAISE EXCEPTION 'Invalid delivery review payload' USING ERRCODE = '22023';
  END IF;

  SELECT
    c.request_id,
    c.billing_account_id,
    c.wallet_id,
    c.api_key_id,
    c.pricing_override_id,
    c.discount_numerator,
    c.discount_denominator,
    c.operation,
    c.model,
    c.usage_digest,
    c.customer_atoms,
    c.lot_allocations,
    c.outcome,
    c.created_at
  INTO v_charge
  FROM public.billing_charges c
  WHERE c.request_id = p_request_id
  LIMIT 1;

  IF NOT FOUND OR v_charge.outcome = 'MODERATION_BLOCKED' OR v_charge.operation = 'videos' THEN
    RETURN false;
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.billing_holds h WHERE h.request_id = p_request_id) THEN
    SELECT COALESCE(
      jsonb_agg(
        jsonb_build_object(
          'lot_id', entry->>'lot_id',
          'amount_atoms', entry->>'amount_atoms'
        )
        ORDER BY ord
      ),
      '[]'::jsonb
    )
    INTO v_lots
    FROM jsonb_array_elements(COALESCE(v_charge.lot_allocations, '[]'::jsonb)) WITH ORDINALITY AS t(entry, ord);

    INSERT INTO public.billing_holds (
      request_id, billing_account_id, wallet_id, api_key_id,
      pricing_override_id, discount_numerator, discount_denominator,
      operation, model, fingerprint, held_atoms, credit_atoms,
      lot_allocations, supplier_holds, state, expires_at, created_at,
      closed_at, reconciliation_started_at, delivery_review
    ) VALUES (
      v_charge.request_id, v_charge.billing_account_id, v_charge.wallet_id, v_charge.api_key_id,
      v_charge.pricing_override_id, v_charge.discount_numerator, v_charge.discount_denominator,
      v_charge.operation, v_charge.model, v_charge.usage_digest,
      v_charge.customer_atoms, 0,
      v_lots, '[]'::jsonb, 'SETTLED',
      v_charge.created_at, v_charge.created_at, v_charge.created_at,
      now(), p_review
    )
    ON CONFLICT (request_id) DO NOTHING
    RETURNING request_id INTO v_inserted;

    IF v_inserted IS NOT NULL THEN
      RETURN true;
    END IF;
  END IF;

  UPDATE public.billing_holds
  SET delivery_review = p_review,
      reconciliation_started_at = COALESCE(reconciliation_started_at, now())
  WHERE request_id = p_request_id
    AND state = 'SETTLED'
    AND delivery_review IS NULL
    AND delivery_write IS NULL
    AND operation <> 'videos';

  RETURN FOUND;
END;
$$;

CREATE OR REPLACE VIEW public.inference_risk_exposure AS
  SELECT h.request_id, h.billing_account_id, (a->>'account_id')::uuid AS supplier_id,
    a->>'currency' AS currency, NULL::timestamptz AS booked_at,
    CASE WHEN jsonb_typeof(a->'held_atoms') = 'string'
      AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
      THEN (a->>'held_atoms')::numeric END AS atoms, a->>'state' AS basis
  FROM public.billing_holds h
  CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
  WHERE ((h.state IN ('HELD', 'UNKNOWN', 'CONFLICT') AND h.supplier_holds @> '[{"state":"HELD"}]')
      OR h.supplier_holds @> '[{"state":"UNKNOWN"}]')
    AND (a->>'state' = 'UNKNOWN' OR (a->>'state' = 'HELD' AND h.state IN ('HELD', 'UNKNOWN', 'CONFLICT')))
  UNION ALL
  SELECT coalesce(e.request_id, cb.request_id), coalesce(h.billing_account_id, cb.billing_account_id, cs.billing_account_id),
    e.entity_id, e.currency, e.created_at, coalesce(cb.supplier_cost_atoms, e.atoms), e.kind
  FROM public.ledger_entries e
  LEFT JOIN public.billing_holds h ON h.request_id = e.request_id
  LEFT JOIN public.billing_charges cb ON e.request_id IS NULL AND cb.supplier_journal_id = e.journal_id
  LEFT JOIN public.billing_charges cs ON e.request_id IS NOT NULL AND h.request_id IS NULL AND cs.request_id = e.request_id
  WHERE e.side = 'SUPPLIER' AND e.kind = 'SUPPLIER_COST' AND e.account = 'upstream:expense'
  UNION ALL
  SELECT h.request_id, h.billing_account_id, f.entity_id, f.currency, f.created_at,
    -f.amount_atoms, 'OVERRUN_INCREASE'
  FROM public.funding_operations f
  JOIN public.billing_holds h ON h.request_id = split_part(f.external_ref, ':', 2)::uuid
  WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_ADJUST'
    AND f.external_ref LIKE 'supplier-overrun:%' AND f.amount_atoms < 0;

CREATE OR REPLACE FUNCTION public.book_inference_risk() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  charges public.inference_risk_exposure[];
  delta record;
BEGIN
  IF TG_TABLE_NAME = 'ledger_entries' THEN
    IF NOT EXISTS (SELECT FROM risk_entries WHERE side = 'SUPPLIER'
      AND kind = 'SUPPLIER_COST' AND account = 'upstream:expense') THEN RETURN NULL; END IF;
  ELSIF NOT EXISTS (SELECT FROM risk_adjustments WHERE side = 'SUPPLIER' AND kind = 'SUPPLIER_ADJUST'
    AND external_ref LIKE 'supplier-overrun:%' AND amount_atoms < 0) THEN
    RETURN NULL;
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Inference limits require read committed isolation';
  END IF;
  LOCK TABLE public.billing_holds IN ROW EXCLUSIVE MODE;
  IF NOT EXISTS (SELECT FROM public.inference_risk_limits) THEN RETURN NULL; END IF;
  IF TG_TABLE_NAME = 'ledger_entries' THEN
    SELECT array_agg(ROW(coalesce(e.request_id, cb.request_id), coalesce(h.billing_account_id, cb.billing_account_id, cs.billing_account_id),
      e.entity_id, e.currency, e.created_at, coalesce(cb.supplier_cost_atoms, e.atoms), e.kind)::public.inference_risk_exposure)
    INTO charges
    FROM risk_entries e
    LEFT JOIN public.billing_holds h ON h.request_id = e.request_id
    LEFT JOIN public.billing_charges cb ON e.request_id IS NULL AND cb.supplier_journal_id = e.journal_id
    LEFT JOIN public.billing_charges cs ON e.request_id IS NOT NULL AND h.request_id IS NULL AND cs.request_id = e.request_id
    WHERE e.side = 'SUPPLIER' AND e.kind = 'SUPPLIER_COST' AND e.account = 'upstream:expense';
  ELSE
    SELECT array_agg(ROW(h.request_id, h.billing_account_id, f.entity_id, f.currency, f.created_at,
      -f.amount_atoms, 'OVERRUN_INCREASE')::public.inference_risk_exposure)
    INTO charges
    FROM risk_adjustments f
    JOIN public.billing_holds h ON h.request_id = split_part(f.external_ref, ':', 2)::uuid
    WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_ADJUST'
      AND f.external_ref LIKE 'supplier-overrun:%' AND f.amount_atoms < 0;
  END IF;
  IF charges IS NULL THEN RETURN NULL; END IF;
  FOR delta IN
    SELECT p.scope, p.scope_id, p.currency,
      coalesce(sum(c.atoms) FILTER (WHERE c.booked_at >= p.cost_since), 0) AS atoms
    FROM unnest(charges) c
    CROSS JOIN LATERAL public.inference_risk_subjects(c.billing_account_id, c.supplier_id) s
    JOIN public.inference_risk_limits p ON p.scope = s.scope AND p.scope_id = s.scope_id
      AND p.currency = c.currency
    GROUP BY p.scope, p.scope_id, p.currency
    ORDER BY p.scope <> 'PLATFORM', p.scope, p.scope_id, p.currency
  LOOP
    UPDATE public.inference_risk_totals SET booked_atoms = booked_atoms + delta.atoms
      WHERE scope = delta.scope AND scope_id = delta.scope_id AND currency = delta.currency;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing inference risk totals'; END IF;
  END LOOP;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.book_inference_risk() FROM PUBLIC;

REVOKE ALL ON FUNCTION public.acquire_leased_holds(
  text, uuid[], uuid[],
  uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[], text[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commit_leased_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamptz, timestamptz, timestamptz, boolean, boolean[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commit_leased_fast_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamptz, timestamptz, timestamptz, boolean, boolean[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.prune_ledger_hot_tables(
  timestamptz, timestamptz, timestamptz, integer
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.open_settled_delivery_review(
  uuid, jsonb
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_data') THEN
    GRANT SELECT ON public.inference_risk_limits TO stg_data;
    GRANT EXECUTE ON FUNCTION public.wallet_lease_hold_is_exclusive(
      uuid, uuid, numeric, jsonb
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.acquire_leased_holds(
      text, uuid[], uuid[],
      uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[], text[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.commit_leased_batch(
      uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
      text[], text[], numeric[], numeric[], text[], text[], text[],
      timestamptz, timestamptz, timestamptz, boolean, boolean[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.commit_leased_fast_batch(
      uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
      text[], text[], numeric[], numeric[], text[], text[], text[],
      timestamptz, timestamptz, timestamptz, boolean, boolean[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_data;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_control') THEN
    GRANT EXECUTE ON FUNCTION public.wallet_lease_hold_is_exclusive(
      uuid, uuid, numeric, jsonb
    ) TO stg_control;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_control;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_worker') THEN
    GRANT EXECUTE ON FUNCTION public.wallet_lease_hold_is_exclusive(
      uuid, uuid, numeric, jsonb
    ) TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.prune_ledger_hot_tables(
      timestamptz, timestamptz, timestamptz, integer
    ) TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_worker;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_audit') THEN
    GRANT SELECT ON public.inference_risk_exposure TO stg_audit;
  END IF;
END
$$;
