CREATE TABLE public.api_key_leases (
  id uuid PRIMARY KEY,
  node_id text NOT NULL,
  api_key_id uuid NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  spend_limit_window text NOT NULL,
  window_start timestamp with time zone NOT NULL,
  window_expires_at timestamp with time zone,
  remaining_atoms numeric(38,0) NOT NULL,
  spent_atoms numeric(38,0) NOT NULL DEFAULT 0,
  state text NOT NULL DEFAULT 'ACTIVE',
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT api_key_leases_spend_limit_window_check CHECK (
    spend_limit_window IN ('LIFETIME', 'DAILY', 'MONTHLY')
  ),
  CONSTRAINT api_key_leases_remaining_atoms_check CHECK (
    remaining_atoms >= 0 AND remaining_atoms <= 99999999999999999999999999999999999999
  ),
  CONSTRAINT api_key_leases_spent_atoms_check CHECK (
    spent_atoms >= 0 AND spent_atoms <= 99999999999999999999999999999999999999
  ),
  CONSTRAINT api_key_leases_state_check CHECK (
    state IN ('ACTIVE', 'CLOSED')
  ),
  CONSTRAINT api_key_leases_closed_zero_check CHECK (
    state = 'ACTIVE' OR (remaining_atoms = 0 AND spent_atoms = 0)
  )
) WITH (
  fillfactor = 80,
  autovacuum_vacuum_scale_factor = 0.0,
  autovacuum_vacuum_threshold = 50,
  autovacuum_vacuum_cost_delay = 0
);

CREATE INDEX api_key_leases_active_key_idx
  ON public.api_key_leases (api_key_id)
  WHERE state = 'ACTIVE';

CREATE INDEX api_key_leases_active_expiry_idx
  ON public.api_key_leases (expires_at, id)
  WHERE state = 'ACTIVE';

CREATE INDEX api_key_leases_active_node_idx
  ON public.api_key_leases (node_id)
  WHERE state = 'ACTIVE';

ALTER TABLE public.billing_holds
  ADD COLUMN api_key_lease_id uuid;

CREATE INDEX billing_holds_open_key_lease_idx
  ON public.billing_holds (api_key_lease_id)
  WHERE state IN ('HELD', 'UNKNOWN') AND api_key_lease_id IS NOT NULL;

ALTER TABLE public.billing_charges
  ADD COLUMN primary_lot_id uuid,
  ADD COLUMN key_spend_counted boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT billing_charges_primary_lot_exclusive_chk CHECK (
    primary_lot_id IS NULL OR lot_allocations = '[]'::jsonb
  );

DROP INDEX IF EXISTS public.billing_charges_api_key_created_idx;
DROP INDEX IF EXISTS public.billing_charges_supplier_journal_idx;
CREATE INDEX billing_charges_supplier_journal_idx
  ON public.billing_charges USING brin (supplier_journal_id)
  WITH (pages_per_range = 16, autosummarize = on)
  WHERE supplier_journal_id IS NOT NULL;

DROP FUNCTION IF EXISTS public.acquire_leased_holds(
  text, uuid[], uuid[],
  uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[], text[]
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
  p_idempotency_keys text[] DEFAULT NULL,
  p_api_key_lease_ids uuid[] DEFAULT NULL,
  p_item_api_key_lease_ids uuid[] DEFAULT NULL
) RETURNS uuid[]
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count integer;
  v_idempotency_keys text[];
  v_item_api_key_lease_ids uuid[];
  v_kl_ids uuid[];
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
  IF p_item_api_key_lease_ids IS NOT NULL AND cardinality(p_item_api_key_lease_ids) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'acquire_leased_holds api key lease array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF v_item_count = 0 THEN
    RETURN '{}'::uuid[];
  END IF;
  v_idempotency_keys := COALESCE(p_idempotency_keys, array_fill(NULL::text, ARRAY[v_item_count]));
  v_item_api_key_lease_ids := COALESCE(p_item_api_key_lease_ids, array_fill(NULL::uuid, ARRAY[v_item_count]));

  v_kl_ids := '{}'::uuid[];
  IF p_api_key_lease_ids IS NOT NULL AND cardinality(p_api_key_lease_ids) > 0 THEN
    PERFORM pg_advisory_xact_lock(88421006, slot)
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(p_api_key_lease_ids) AS t(id) WHERE id IS NOT NULL ORDER BY slot) s;

    WITH req AS MATERIALIZED (
      SELECT DISTINCT id
      FROM unnest(p_api_key_lease_ids) AS u(id)
      WHERE id IS NOT NULL
      ORDER BY id
    )
    SELECT COALESCE(array_agg(l.id ORDER BY req.id), '{}'::uuid[])
    INTO v_kl_ids
    FROM req
    CROSS JOIN LATERAL (
      SELECT kl.id, kl.node_id, kl.state, kl.expires_at, kl.window_expires_at
      FROM public.api_key_leases kl
      WHERE kl.id = req.id
      LIMIT 1
      FOR KEY SHARE
    ) l
    WHERE l.node_id = p_node_id
      AND l.state = 'ACTIVE'
      AND l.expires_at > clock_timestamp()
      AND (l.window_expires_at IS NULL OR l.window_expires_at > clock_timestamp());
  END IF;

  IF p_wallet_lease_ids IS NOT NULL AND cardinality(p_wallet_lease_ids) > 0 THEN
    PERFORM pg_advisory_xact_lock(88421004, slot)
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(p_wallet_lease_ids) AS t(id) WHERE id IS NOT NULL ORDER BY slot) s;
  END IF;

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

  IF p_supplier_lease_ids IS NOT NULL AND cardinality(p_supplier_lease_ids) > 0 THEN
    PERFORM pg_advisory_xact_lock(88421005, slot)
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(p_supplier_lease_ids) AS t(id) WHERE id IS NOT NULL ORDER BY slot) s;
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

  v_now := clock_timestamp();

  IF cardinality(v_kl_ids) = 0 THEN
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
        v_idempotency_keys,
        v_item_api_key_lease_ids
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
        api_key_lease_id,
        ord
      )
      JOIN active_wallet_leases awl ON awl.id = u.wallet_lease_id
      JOIN active_supplier_leases asl ON asl.id = u.supplier_lease_id
      WHERE u.request_id IS NOT NULL
        AND u.held_atoms IS NOT NULL
        AND u.held_atoms >= 0
        AND u.api_key_lease_id IS NULL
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
      SELECT
        e.request_id,
        e.billing_account_id,
        e.wallet_id,
        e.api_key_id,
        e.pricing_override_id,
        e.discount_numerator,
        e.discount_denominator,
        e.operation,
        e.model,
        e.idempotency_key,
        e.fingerprint,
        e.held_atoms,
        e.supplier_holds::jsonb AS supplier_holds,
        e.wallet_lease_id,
        e.supplier_lease_id,
        e.expires_at
      FROM eligible e
      WHERE e.wallet_lease_id IN (SELECT id FROM wl_ok)
    ), sl_incoming AS (
      SELECT
        e.supplier_lease_id AS id,
        COALESCE(sum(
          CASE
            WHEN jsonb_array_length(e.supplier_holds) = 1 THEN
              CASE
                WHEN e.supplier_holds->0->>'state' IN ('HELD', 'UNKNOWN') THEN
                  CASE
                    WHEN jsonb_typeof(e.supplier_holds->0->'held_atoms') = 'string'
                      AND e.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                    THEN (e.supplier_holds->0->>'held_atoms')::numeric
                    ELSE asl.remaining_atoms + 1
                  END
                ELSE 0
              END
            WHEN jsonb_array_length(e.supplier_holds) = 0 THEN 0
            ELSE COALESCE((
              SELECT sum(
                CASE
                  WHEN jsonb_typeof(elem->'held_atoms') = 'string'
                    AND elem->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                  THEN (elem->>'held_atoms')::numeric
                  ELSE asl.remaining_atoms + 1
                END
              )
              FROM jsonb_array_elements(e.supplier_holds) AS elem
              WHERE elem->>'state' IN ('HELD', 'UNKNOWN')
            ), 0)
          END
        ), 0) AS incoming_atoms
      FROM wl_eligible e
      JOIN active_supplier_leases asl ON asl.id = e.supplier_lease_id
      GROUP BY e.supplier_lease_id
    ), sl_ok AS MATERIALIZED (
      SELECT si.id
      FROM sl_incoming si
      JOIN active_supplier_leases asl ON asl.id = si.id
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(
          CASE
            WHEN jsonb_array_length(h.supplier_holds) = 1 THEN
              CASE
                WHEN h.supplier_holds->0->>'state' IN ('HELD', 'UNKNOWN') THEN
                  CASE
                    WHEN jsonb_typeof(h.supplier_holds->0->'held_atoms') = 'string'
                      AND h.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                    THEN (h.supplier_holds->0->>'held_atoms')::numeric
                    ELSE asl.remaining_atoms + 1
                  END
                ELSE 0
              END
            WHEN jsonb_array_length(h.supplier_holds) = 0 THEN 0
            ELSE COALESCE((
              SELECT sum(
                CASE
                  WHEN jsonb_typeof(a->'held_atoms') = 'string'
                    AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                  THEN (a->>'held_atoms')::numeric
                  ELSE asl.remaining_atoms + 1
                END
              )
              FROM jsonb_array_elements(h.supplier_holds) AS a
              WHERE a->>'state' IN ('HELD', 'UNKNOWN')
            ), 0)
          END
        ), 0) AS existing_atoms
        FROM public.billing_holds h
        WHERE h.supplier_lease_id = si.id
          AND h.supplier_lease_id IS NOT NULL
          AND h.state IN ('HELD', 'UNKNOWN')
      ) oh
      WHERE oh.existing_atoms + si.incoming_atoms <= asl.remaining_atoms
    ), ins AS (
      INSERT INTO public.billing_holds (
        request_id, billing_account_id, wallet_id, api_key_id, key_reserved_atoms,
        pricing_override_id, discount_numerator, discount_denominator,
        operation, model, idempotency_key, fingerprint,
        held_atoms, credit_atoms, lot_allocations, supplier_holds,
        wallet_lease_id, supplier_lease_id, api_key_lease_id, state, expires_at
      )
      SELECT
        e.request_id, e.billing_account_id, e.wallet_id, e.api_key_id, 0,
        e.pricing_override_id, e.discount_numerator, e.discount_denominator,
        e.operation, e.model, e.idempotency_key, e.fingerprint,
        e.held_atoms, 0, '[]'::jsonb, e.supplier_holds,
        e.wallet_lease_id, e.supplier_lease_id, NULL::uuid, 'HELD', e.expires_at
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
  ELSE
    WITH active_key_leases AS MATERIALIZED (
      SELECT kl.id, kl.api_key_id, kl.billing_account_id, kl.remaining_atoms
      FROM unnest(v_kl_ids) AS acquired(id)
      CROSS JOIN LATERAL (
        SELECT l.id, l.api_key_id, l.billing_account_id, l.node_id, l.state,
          l.remaining_atoms, l.expires_at, l.window_expires_at
        FROM public.api_key_leases l
        WHERE l.id = acquired.id
        LIMIT 1
      ) kl
      WHERE kl.node_id = p_node_id
        AND kl.state = 'ACTIVE'
        AND kl.expires_at > v_now
        AND (kl.window_expires_at IS NULL OR kl.window_expires_at > v_now)
    ), active_wallet_leases AS MATERIALIZED (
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
        u.api_key_lease_id,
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
        v_idempotency_keys,
        v_item_api_key_lease_ids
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
        api_key_lease_id,
        ord
      )
      JOIN active_wallet_leases awl ON awl.id = u.wallet_lease_id
      JOIN active_supplier_leases asl ON asl.id = u.supplier_lease_id
      LEFT JOIN active_key_leases akl ON akl.id = u.api_key_lease_id
      WHERE u.request_id IS NOT NULL
        AND u.held_atoms IS NOT NULL
        AND u.held_atoms >= 0
        AND (
          u.api_key_lease_id IS NULL
          OR (
            akl.id IS NOT NULL
            AND u.api_key_id IS NOT NULL
            AND akl.api_key_id = u.api_key_id
            AND akl.billing_account_id = u.billing_account_id
          )
        )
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
    ), kl_incoming AS (
      SELECT e.api_key_lease_id AS id, sum(e.held_atoms) AS incoming_atoms
      FROM eligible e
      WHERE e.api_key_lease_id IS NOT NULL
      GROUP BY e.api_key_lease_id
    ), kl_ok AS MATERIALIZED (
      SELECT ki.id
      FROM kl_incoming ki
      JOIN active_key_leases akl ON akl.id = ki.id
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(h.held_atoms), 0) AS existing_atoms
        FROM public.billing_holds h
        WHERE h.api_key_lease_id = ki.id
          AND h.api_key_lease_id IS NOT NULL
          AND h.state IN ('HELD', 'UNKNOWN')
      ) oh
      WHERE oh.existing_atoms + ki.incoming_atoms <= akl.remaining_atoms
    ), kl_eligible AS MATERIALIZED (
      SELECT e.*
      FROM eligible e
      WHERE e.api_key_lease_id IS NULL
         OR e.api_key_lease_id IN (SELECT id FROM kl_ok)
    ), wl_incoming AS (
      SELECT e.wallet_lease_id AS id, sum(e.held_atoms) AS incoming_atoms
      FROM kl_eligible e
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
      SELECT
        e.request_id,
        e.billing_account_id,
        e.wallet_id,
        e.api_key_id,
        e.pricing_override_id,
        e.discount_numerator,
        e.discount_denominator,
        e.operation,
        e.model,
        e.idempotency_key,
        e.fingerprint,
        e.held_atoms,
        e.supplier_holds::jsonb AS supplier_holds,
        e.wallet_lease_id,
        e.supplier_lease_id,
        e.api_key_lease_id,
        e.expires_at
      FROM kl_eligible e
      WHERE e.wallet_lease_id IN (SELECT id FROM wl_ok)
    ), sl_incoming AS (
      SELECT
        e.supplier_lease_id AS id,
        COALESCE(sum(
          CASE
            WHEN jsonb_array_length(e.supplier_holds) = 1 THEN
              CASE
                WHEN e.supplier_holds->0->>'state' IN ('HELD', 'UNKNOWN') THEN
                  CASE
                    WHEN jsonb_typeof(e.supplier_holds->0->'held_atoms') = 'string'
                      AND e.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                    THEN (e.supplier_holds->0->>'held_atoms')::numeric
                    ELSE asl.remaining_atoms + 1
                  END
                ELSE 0
              END
            WHEN jsonb_array_length(e.supplier_holds) = 0 THEN 0
            ELSE COALESCE((
              SELECT sum(
                CASE
                  WHEN jsonb_typeof(elem->'held_atoms') = 'string'
                    AND elem->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                  THEN (elem->>'held_atoms')::numeric
                  ELSE asl.remaining_atoms + 1
                END
              )
              FROM jsonb_array_elements(e.supplier_holds) AS elem
              WHERE elem->>'state' IN ('HELD', 'UNKNOWN')
            ), 0)
          END
        ), 0) AS incoming_atoms
      FROM wl_eligible e
      JOIN active_supplier_leases asl ON asl.id = e.supplier_lease_id
      GROUP BY e.supplier_lease_id
    ), sl_ok AS MATERIALIZED (
      SELECT si.id
      FROM sl_incoming si
      JOIN active_supplier_leases asl ON asl.id = si.id
      CROSS JOIN LATERAL (
        SELECT COALESCE(sum(
          CASE
            WHEN jsonb_array_length(h.supplier_holds) = 1 THEN
              CASE
                WHEN h.supplier_holds->0->>'state' IN ('HELD', 'UNKNOWN') THEN
                  CASE
                    WHEN jsonb_typeof(h.supplier_holds->0->'held_atoms') = 'string'
                      AND h.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                    THEN (h.supplier_holds->0->>'held_atoms')::numeric
                    ELSE asl.remaining_atoms + 1
                  END
                ELSE 0
              END
            WHEN jsonb_array_length(h.supplier_holds) = 0 THEN 0
            ELSE COALESCE((
              SELECT sum(
                CASE
                  WHEN jsonb_typeof(a->'held_atoms') = 'string'
                    AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                  THEN (a->>'held_atoms')::numeric
                  ELSE asl.remaining_atoms + 1
                END
              )
              FROM jsonb_array_elements(h.supplier_holds) AS a
              WHERE a->>'state' IN ('HELD', 'UNKNOWN')
            ), 0)
          END
        ), 0) AS existing_atoms
        FROM public.billing_holds h
        WHERE h.supplier_lease_id = si.id
          AND h.supplier_lease_id IS NOT NULL
          AND h.state IN ('HELD', 'UNKNOWN')
      ) oh
      WHERE oh.existing_atoms + si.incoming_atoms <= asl.remaining_atoms
    ), ins AS (
      INSERT INTO public.billing_holds (
        request_id, billing_account_id, wallet_id, api_key_id, key_reserved_atoms,
        pricing_override_id, discount_numerator, discount_denominator,
        operation, model, idempotency_key, fingerprint,
        held_atoms, credit_atoms, lot_allocations, supplier_holds,
        wallet_lease_id, supplier_lease_id, api_key_lease_id, state, expires_at
      )
      SELECT
        e.request_id, e.billing_account_id, e.wallet_id, e.api_key_id, 0,
        e.pricing_override_id, e.discount_numerator, e.discount_denominator,
        e.operation, e.model, e.idempotency_key, e.fingerprint,
        e.held_atoms, 0, '[]'::jsonb, e.supplier_holds,
        e.wallet_lease_id, e.supplier_lease_id, e.api_key_lease_id, 'HELD', e.expires_at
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
  END IF;

  RETURN COALESCE(v_admitted, '{}'::uuid[]);
END;
$$;

DROP FUNCTION IF EXISTS public.commit_leased_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamp with time zone, timestamp with time zone, timestamp with time zone,
  boolean, boolean[]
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
  p_observed_bases boolean[] DEFAULT NULL,
  p_api_key_lease_ids uuid[] DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count INTEGER;
  v_ok_holds INTEGER;
  v_needs_slow BOOLEAN;
  v_observed_bases BOOLEAN[];
  v_api_key_lease_ids UUID[];
  v_now TIMESTAMP WITH TIME ZONE;
  v_renew_cutoff TIMESTAMP WITH TIME ZONE;
  v_next_exp TIMESTAMP WITH TIME ZONE;
  v_kl_matched INTEGER;
  v_wl_matched INTEGER;
  v_sl_matched INTEGER;
  v_kl_pos_count INTEGER;
  v_wl_pos_count INTEGER;
  v_sl_pos_count INTEGER;
  v_kl_debited INTEGER;
  v_wl_debited INTEGER;
  v_sl_debited INTEGER;
  v_kl_exp JSONB;
  v_wl_exp JSONB;
  v_sl_exp JSONB;
  v_ts_bytes BYTEA;
  v_hold_ctids TID[];
  v_item_sup_accts TEXT[];
  v_item_sup_cells JSONB[];
  v_kl_ids UUID[];
  v_kl_needs NUMERIC[];
  v_kl_ctids TID[];
  v_kl_rem NUMERIC[];
  v_kl_key_ids UUID[];
  v_kl_acct_ids UUID[];
  v_wl_ids UUID[];
  v_wl_needs NUMERIC[];
  v_wl_ctids TID[];
  v_wl_lot_ids UUID[];
  v_wl_wallet_ids UUID[];
  v_wl_curs TEXT[];
  v_wl_rem NUMERIC[];
  v_sl_ids UUID[];
  v_sl_needs NUMERIC[];
  v_sl_ctids TID[];
  v_sl_accts UUID[];
  v_sl_curs TEXT[];
  v_sl_cells SMALLINT[];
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
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb, 'kl_expiries', '{}'::jsonb);
  END IF;
  v_item_count := cardinality(p_request_ids);
  IF v_item_count = 0 THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb, 'kl_expiries', '{}'::jsonb);
  END IF;
  IF p_observed_bases IS NOT NULL AND cardinality(p_observed_bases) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_batch observed_bases array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF p_api_key_lease_ids IS NOT NULL AND cardinality(p_api_key_lease_ids) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_batch api_key_lease_ids array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('fast', false);
  END IF;
  v_observed_bases := COALESCE(p_observed_bases, array_fill(false, ARRAY[v_item_count]));
  v_api_key_lease_ids := COALESCE(p_api_key_lease_ids, array_fill(NULL::uuid, ARRAY[v_item_count]));

  WITH base AS MATERIALIZED (
    SELECT
      x.request_id,
      x.wallet_id,
      x.api_key_id,
      x.api_key_lease_id,
      x.wallet_lease_id,
      x.supplier_lease_id,
      x.customer_atoms,
      x.supplier_atoms
    FROM unnest(
      p_request_ids,
      p_wallet_ids,
      p_api_key_ids,
      v_api_key_lease_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_customer_atoms,
      p_supplier_atoms
    ) AS x(request_id, wallet_id, api_key_id, api_key_lease_id, wallet_lease_id, supplier_lease_id, customer_atoms, supplier_atoms)
  ),
  kl_agg AS (
    SELECT api_key_lease_id AS id, sum(customer_atoms) AS need
    FROM base
    WHERE api_key_lease_id IS NOT NULL
    GROUP BY api_key_lease_id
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
    kl.ids,
    kl.needs,
    kl.pos_count,
    wl.ids,
    wl.needs,
    wl.pos_count,
    sl.ids,
    sl.needs,
    sl.pos_count,
    s.w_ids,
    s.needs_slow
  INTO
    v_kl_ids,
    v_kl_needs,
    v_kl_pos_count,
    v_wl_ids,
    v_wl_needs,
    v_wl_pos_count,
    v_sl_ids,
    v_sl_needs,
    v_sl_pos_count,
    v_w_ids,
    v_needs_slow
  FROM (
    SELECT
      COALESCE(array_agg(id ORDER BY id), '{}'::uuid[]) AS ids,
      COALESCE(array_agg(need ORDER BY id), '{}'::numeric[]) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM kl_agg
  ) kl
  CROSS JOIN (
    SELECT
      array_agg(id ORDER BY id) AS ids,
      array_agg(need ORDER BY id) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM wl_agg
  ) wl
  CROSS JOIN (
    SELECT
      array_agg(id ORDER BY id) AS ids,
      array_agg(need ORDER BY id) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM sl_agg
  ) sl
  CROSS JOIN (
    SELECT
      array_agg(DISTINCT b.wallet_id ORDER BY b.wallet_id) AS w_ids,
      (count(DISTINCT b.request_id) <> v_item_count)
        OR COALESCE(
          bool_or(
            b.customer_atoms IS NULL
              OR b.supplier_atoms IS NULL
              OR b.customer_atoms < 0
              OR b.supplier_atoms < 0
              OR b.wallet_id IS NULL
              OR b.wallet_lease_id IS NULL
              OR b.supplier_lease_id IS NULL
          ),
          false
        )
        OR COALESCE(bool_or(b.api_key_lease_id IS NOT NULL AND b.api_key_id IS NULL), false) AS needs_slow
    FROM base b
  ) s;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  WITH req_h AS MATERIALIZED (
    SELECT id FROM unnest(p_request_ids) AS u(id) ORDER BY id
  ), locked AS MATERIALIZED (
    SELECT
      h.ctid,
      h.request_id,
      h.billing_account_id,
      h.wallet_id,
      h.api_key_id,
      h.state,
      h.held_atoms,
      h.credit_atoms,
      h.lot_allocations,
      h.wallet_lease_id,
      h.supplier_lease_id,
      h.api_key_lease_id,
      h.key_reserved_atoms,
      h.supplier_holds
    FROM req_h req
    CROSS JOIN LATERAL (
      SELECT
        h0.ctid,
        h0.request_id,
        h0.billing_account_id,
        h0.wallet_id,
        h0.api_key_id,
        h0.state,
        h0.held_atoms,
        h0.credit_atoms,
        h0.lot_allocations,
        h0.wallet_lease_id,
        h0.supplier_lease_id,
        h0.api_key_lease_id,
        h0.key_reserved_atoms,
        h0.supplier_holds
      FROM public.billing_holds h0
      WHERE h0.request_id = req.id
      LIMIT 1
      FOR NO KEY UPDATE
    ) h
  ), checked AS (
    SELECT
      u.ord,
      l.ctid,
      l.state = 'HELD'
        AND l.credit_atoms = 0
        AND l.lot_allocations = '[]'::jsonb
        AND l.key_reserved_atoms = 0
        AND l.wallet_id = u.wallet_id
        AND l.billing_account_id = u.billing_account_id
        AND l.wallet_lease_id IS NOT DISTINCT FROM u.wallet_lease_id
        AND l.supplier_lease_id IS NOT DISTINCT FROM u.supplier_lease_id
        AND l.api_key_lease_id IS NOT DISTINCT FROM u.api_key_lease_id
        AND u.customer_atoms <= l.held_atoms
        AND (
          u.api_key_lease_id IS NULL
          OR (
            u.api_key_id IS NOT NULL
            AND l.api_key_id IS NOT DISTINCT FROM u.api_key_id
          )
        )
        AND sup.ok AS hold_ok,
      sup.account_id AS sup_account_id,
      sup.cell AS sup_cell
    FROM unnest(
      p_request_ids,
      p_billing_account_ids,
      p_wallet_ids,
      p_api_key_ids,
      v_api_key_lease_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_selected_attempt_ids,
      p_channel_ids,
      p_supplier_currencies,
      p_customer_atoms,
      p_supplier_atoms
    ) WITH ORDINALITY AS u(
      request_id,
      billing_account_id,
      wallet_id,
      api_key_id,
      api_key_lease_id,
      wallet_lease_id,
      supplier_lease_id,
      selected_attempt_id,
      channel_id,
      supplier_currency,
      customer_atoms,
      supplier_atoms,
      ord
    )
    JOIN locked l ON l.request_id = u.request_id
    CROSS JOIN LATERAL (
      SELECT
        CASE
          WHEN jsonb_typeof(l.supplier_holds) = 'array' AND jsonb_array_length(l.supplier_holds) = 1 THEN
            COALESCE(
              (l.supplier_holds->0->>'state') = 'HELD'
              AND lower(l.supplier_holds->0->>'attempt_id') = u.selected_attempt_id::text
              AND (l.supplier_holds->0->>'channel_id') = u.channel_id::text
              AND (l.supplier_holds->0->>'currency') = u.supplier_currency
              AND (
                CASE
                  WHEN jsonb_typeof(l.supplier_holds->0->'held_atoms') = 'string'
                    AND (l.supplier_holds->0->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$'
                  THEN (l.supplier_holds->0->>'held_atoms')::numeric >= u.supplier_atoms
                  ELSE false
                END
              ),
              false
            )
          WHEN jsonb_typeof(l.supplier_holds) = 'array' THEN
            COALESCE((
              SELECT
                count(*) FILTER (WHERE a->>'state' IN ('HELD', 'UNKNOWN')) = 1
                AND COALESCE(bool_and(COALESCE(a->>'state' IN ('HELD', 'UNKNOWN', 'SETTLED', 'RELEASED'), false)), false)
                AND count(*) FILTER (
                  WHERE a->>'state' = 'HELD'
                    AND lower(a->>'attempt_id') = u.selected_attempt_id::text
                    AND (a->>'channel_id') = u.channel_id::text
                    AND (a->>'currency') = u.supplier_currency
                    AND (
                      CASE
                        WHEN jsonb_typeof(a->'held_atoms') = 'string'
                          AND (a->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$'
                        THEN (a->>'held_atoms')::numeric >= u.supplier_atoms
                        ELSE false
                      END
                    )
                ) = 1
              FROM jsonb_array_elements(l.supplier_holds) AS a
            ), false)
          ELSE false
        END AS ok,
        CASE
          WHEN jsonb_typeof(l.supplier_holds) = 'array' AND jsonb_array_length(l.supplier_holds) = 1 THEN
            lower(l.supplier_holds->0->>'account_id')
          WHEN jsonb_typeof(l.supplier_holds) = 'array' THEN
            (SELECT lower(a->>'account_id') FROM jsonb_array_elements(l.supplier_holds) AS a WHERE a->>'state' = 'HELD' LIMIT 1)
        END AS account_id,
        CASE
          WHEN jsonb_typeof(l.supplier_holds) = 'array' AND jsonb_array_length(l.supplier_holds) = 1 THEN
            l.supplier_holds->0->'cell'
          WHEN jsonb_typeof(l.supplier_holds) = 'array' THEN
            (SELECT a->'cell' FROM jsonb_array_elements(l.supplier_holds) AS a WHERE a->>'state' = 'HELD' LIMIT 1)
        END AS cell
    ) sup
  )
  SELECT
    count(*) FILTER (WHERE hold_ok),
    array_agg(ctid ORDER BY ord),
    array_agg(sup_account_id ORDER BY ord),
    array_agg(sup_cell ORDER BY ord)
  INTO v_ok_holds, v_hold_ctids, v_item_sup_accts, v_item_sup_cells
  FROM checked;

  IF v_ok_holds <> v_item_count THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  PERFORM pg_advisory_xact_lock(ns, slot)
  FROM (
    SELECT 2 AS tier, 88421006 AS ns, hashtext(id::text) AS slot FROM unnest(v_kl_ids) AS t(id) WHERE id IS NOT NULL
    UNION
    SELECT 3, 88421004, hashtext(id::text) FROM unnest(v_wl_ids) AS t(id) WHERE id IS NOT NULL
    UNION
    SELECT 4, 88421005, hashtext(id::text) FROM unnest(v_sl_ids) AS t(id) WHERE id IS NOT NULL
    ORDER BY 1, 3
  ) locks;

  v_now := clock_timestamp();

  SELECT
    kl.matched,
    kl.ctids,
    kl.key_ids,
    kl.acct_ids,
    kl.rems,
    wl.matched,
    wl.ctids,
    wl.wallet_ids,
    wl.curs,
    wl.rems,
    wl.lot_ids,
    sl.matched,
    sl.ctids,
    sl.accts,
    sl.curs,
    sl.cells,
    sl.rems,
    w.needs_slow,
    w.avail_ids,
    w.avail_atoms,
    w.acct_ids,
    w.curs
  INTO
    v_kl_matched,
    v_kl_ctids,
    v_kl_key_ids,
    v_kl_acct_ids,
    v_kl_rem,
    v_wl_matched,
    v_wl_ctids,
    v_wl_wallet_ids,
    v_wl_curs,
    v_wl_rem,
    v_wl_lot_ids,
    v_sl_matched,
    v_sl_ctids,
    v_sl_accts,
    v_sl_curs,
    v_sl_cells,
    v_sl_rem,
    v_needs_slow,
    v_w_avail_ids,
    v_w_avail_atoms,
    v_w_acct_ids,
    v_w_curs
  FROM (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(l.ctid ORDER BY req.ord), '{}'::tid[]) AS ctids,
      COALESCE(array_agg(l.api_key_id ORDER BY req.ord), '{}'::uuid[]) AS key_ids,
      COALESCE(array_agg(l.billing_account_id ORDER BY req.ord), '{}'::uuid[]) AS acct_ids,
      COALESCE(array_agg(l.remaining_atoms ORDER BY req.ord), '{}'::numeric[]) AS rems
    FROM unnest(v_kl_ids, v_kl_needs) WITH ORDINALITY AS req(id, need, ord)
    CROSS JOIN LATERAL (
      SELECT
        kl0.ctid,
        kl0.api_key_id,
        kl0.billing_account_id,
        kl0.remaining_atoms,
        kl0.state,
        kl0.expires_at,
        kl0.window_expires_at
      FROM public.api_key_leases kl0
      WHERE kl0.id = req.id
      LIMIT 1
    ) l
    WHERE l.state = 'ACTIVE'
      AND l.expires_at > v_now
      AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now)
      AND l.remaining_atoms >= req.need
  ) kl
  CROSS JOIN (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(l.ctid ORDER BY req.ord), '{}'::tid[]) AS ctids,
      COALESCE(array_agg(l.wallet_id ORDER BY req.ord), '{}'::uuid[]) AS wallet_ids,
      COALESCE(array_agg(l.currency ORDER BY req.ord), '{}'::text[]) AS curs,
      COALESCE(array_agg(l.remaining_atoms ORDER BY req.ord), '{}'::numeric[]) AS rems,
      COALESCE(array_agg(l.single_lot_id ORDER BY req.ord), '{}'::uuid[]) AS lot_ids
    FROM unnest(v_wl_ids, v_wl_needs) WITH ORDINALITY AS req(id, need, ord)
    CROSS JOIN LATERAL (
      SELECT
        wl0.ctid,
        wl0.wallet_id,
        wl0.currency,
        wl0.remaining_atoms,
        wl0.state,
        wl0.expires_at,
        wl0.earliest_lot_expires_at,
        wl0.spent_lot_id,
        wl0.lot_allocations,
        CASE
          WHEN req.need > 0 THEN
            CASE
              WHEN jsonb_typeof(wl0.lot_allocations) = 'array' THEN
                CASE
                  WHEN jsonb_array_length(wl0.lot_allocations) = 1
                    AND wl0.lot_allocations->0->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                  THEN (wl0.lot_allocations->0->>'lot_id')::uuid
                END
            END
        END AS single_lot_id
      FROM public.wallet_leases wl0
      WHERE wl0.id = req.id
      LIMIT 1
    ) l
    WHERE l.state = 'ACTIVE'
      AND l.expires_at > v_now
      AND (l.earliest_lot_expires_at IS NULL OR l.earliest_lot_expires_at > v_now)
      AND (
        req.need = 0
        OR (
          l.remaining_atoms >= req.need
          AND l.single_lot_id IS NOT NULL
          AND (
            CASE
              WHEN jsonb_typeof(l.lot_allocations->0->'amount_atoms') = 'string'
                AND l.lot_allocations->0->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
              THEN (l.lot_allocations->0->>'amount_atoms')::numeric
            END
          ) = l.remaining_atoms
          AND (l.spent_lot_id IS NULL OR l.spent_lot_id = l.single_lot_id)
        )
      )
  ) wl
  CROSS JOIN (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(l.ctid ORDER BY req.ord), '{}'::tid[]) AS ctids,
      COALESCE(array_agg(l.account_id ORDER BY req.ord), '{}'::uuid[]) AS accts,
      COALESCE(array_agg(l.currency ORDER BY req.ord), '{}'::text[]) AS curs,
      COALESCE(array_agg(l.cell ORDER BY req.ord), '{}'::smallint[]) AS cells,
      COALESCE(array_agg(l.remaining_atoms ORDER BY req.ord), '{}'::numeric[]) AS rems
    FROM unnest(v_sl_ids, v_sl_needs) WITH ORDINALITY AS req(id, need, ord)
    CROSS JOIN LATERAL (
      SELECT sl0.ctid, sl0.account_id, sl0.currency, sl0.cell, sl0.remaining_atoms, sl0.state, sl0.expires_at
      FROM public.supplier_leases sl0
      WHERE sl0.id = req.id
      LIMIT 1
    ) l
    WHERE l.state = 'ACTIVE'
      AND l.expires_at > v_now
      AND l.remaining_atoms >= req.need
  ) sl
  CROSS JOIN (
    SELECT
      (count(*) <> cardinality(v_w_ids))
        OR COALESCE(bool_or(w0.debt_atoms > 0), false) AS needs_slow,
      COALESCE(array_agg(w0.id), '{}'::uuid[]) AS avail_ids,
      COALESCE(array_agg(w0.available_atoms), '{}'::numeric[]) AS avail_atoms,
      COALESCE(array_agg(w0.billing_account_id), '{}'::uuid[]) AS acct_ids,
      COALESCE(array_agg(w0.currency), '{}'::text[]) AS curs
    FROM unnest(v_w_ids) AS req(id)
    CROSS JOIN LATERAL (
      SELECT w1.id, w1.debt_atoms, w1.available_atoms, w1.billing_account_id, w1.currency
      FROM public.wallets w1
      WHERE w1.id = req.id
      LIMIT 1
    ) w0
  ) w;

  IF v_kl_matched <> cardinality(v_kl_ids)
    OR v_wl_matched <> cardinality(v_wl_ids)
    OR v_sl_matched <> cardinality(v_sl_ids)
    OR COALESCE(v_needs_slow, true)
  THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    SELECT 1
    FROM unnest(
      p_billing_account_ids,
      p_wallet_ids,
      p_api_key_ids,
      v_api_key_lease_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_currencies,
      p_supplier_currencies,
      v_item_sup_accts,
      v_item_sup_cells
    ) AS u(
      billing_account_id,
      wallet_id,
      api_key_id,
      api_key_lease_id,
      wallet_lease_id,
      supplier_lease_id,
      currency,
      supplier_currency,
      sup_acct,
      sup_cell
    )
    LEFT JOIN unnest(v_wl_ids, v_wl_wallet_ids, v_wl_curs) AS wl(id, wallet_id, currency)
      ON wl.id = u.wallet_lease_id
    LEFT JOIN unnest(v_w_avail_ids, v_w_acct_ids, v_w_curs) AS w(id, billing_account_id, currency)
      ON w.id = u.wallet_id
    LEFT JOIN unnest(v_sl_ids, v_sl_accts, v_sl_curs, v_sl_cells) AS sl(id, account_id, currency, cell)
      ON sl.id = u.supplier_lease_id
    LEFT JOIN unnest(v_kl_ids, v_kl_key_ids, v_kl_acct_ids) AS kl(id, api_key_id, billing_account_id)
      ON kl.id = u.api_key_lease_id
    WHERE wl.wallet_id IS DISTINCT FROM u.wallet_id
      OR wl.currency IS DISTINCT FROM u.currency
      OR w.billing_account_id IS DISTINCT FROM u.billing_account_id
      OR w.currency IS DISTINCT FROM u.currency
      OR sl.currency IS DISTINCT FROM u.supplier_currency
      OR u.sup_acct IS DISTINCT FROM sl.account_id::text
      OR NOT COALESCE(u.sup_cell IN (to_jsonb(sl.cell), to_jsonb(sl.cell::text)), false)
      OR (
        u.api_key_lease_id IS NOT NULL
        AND (
          kl.id IS NULL
          OR kl.api_key_id IS DISTINCT FROM u.api_key_id
          OR kl.billing_account_id IS DISTINCT FROM u.billing_account_id
        )
      )
    UNION ALL
    SELECT 1
    FROM unnest(v_kl_ids, v_kl_needs, v_kl_rem, v_kl_key_ids, v_kl_acct_ids)
      AS req(lid, need, rem, api_key_id, billing_account_id)
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(sum(h.held_atoms), 0) AS all_claimed,
        COALESCE(sum(h.held_atoms) FILTER (WHERE NOT (h.request_id = ANY(p_request_ids))), 0) AS other_claimed,
        COALESCE(bool_and(
          h.key_reserved_atoms = 0
          AND h.api_key_id IS NOT DISTINCT FROM req.api_key_id
          AND h.billing_account_id IS NOT DISTINCT FROM req.billing_account_id
        ), true) AS valid_claims
      FROM public.billing_holds h
      WHERE h.api_key_lease_id = req.lid
        AND h.api_key_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE NOT oh.valid_claims
      OR oh.all_claimed > req.rem
      OR oh.other_claimed + req.need > req.rem
    UNION ALL
    SELECT 1
    FROM unnest(v_wl_ids, v_wl_wallet_ids, v_wl_needs, v_wl_rem)
      AS req(lid, wallet_id, need, rem)
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(sum(h.held_atoms), 0) AS all_claimed,
        COALESCE(sum(h.held_atoms) FILTER (WHERE NOT (h.request_id = ANY(p_request_ids))), 0) AS other_claimed,
        COALESCE(bool_and(
          public.wallet_lease_hold_is_exclusive(h.wallet_id, req.wallet_id, h.credit_atoms, h.lot_allocations)
        ), true) AS valid_claims
      FROM public.billing_holds h
      WHERE h.wallet_lease_id = req.lid
        AND h.wallet_lease_id IS NOT NULL
        AND h.state IN ('HELD', 'UNKNOWN')
    ) oh
    WHERE NOT oh.valid_claims
      OR oh.all_claimed > req.rem
      OR oh.other_claimed + req.need > req.rem
    UNION ALL
    SELECT 1
    FROM unnest(v_sl_ids, v_sl_accts, v_sl_curs, v_sl_cells, v_sl_needs, v_sl_rem)
      AS req(lid, account_id, currency, cell, need, rem)
    CROSS JOIN LATERAL (
      SELECT
        COALESCE(bool_and(hc.valid_hold), true) AS valid_claims,
        COALESCE(sum(hc.claimed), 0) AS all_claimed,
        COALESCE(sum(hc.claimed) FILTER (WHERE NOT (hc.request_id = ANY(p_request_ids))), 0) AS other_claimed
      FROM (
        SELECT
          h.request_id,
          CASE
            WHEN jsonb_typeof(h.supplier_holds) = 'array' AND jsonb_array_length(h.supplier_holds) = 1 THEN
              COALESCE(
                (h.supplier_holds->0->>'state') IN ('HELD', 'UNKNOWN')
                AND (h.state = 'UNKNOWN' OR (h.supplier_holds->0->>'state') = 'HELD')
                AND lower(h.supplier_holds->0->>'account_id') = req.account_id::text
                AND (h.supplier_holds->0->>'currency') = req.currency
                AND (h.supplier_holds->0->'cell') IN (to_jsonb(req.cell), to_jsonb(req.cell::text))
                AND jsonb_typeof(h.supplier_holds->0->'held_atoms') = 'string'
                AND (h.supplier_holds->0->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$',
                false
              )
            WHEN jsonb_typeof(h.supplier_holds) = 'array' THEN
              COALESCE((
                SELECT
                  count(*) FILTER (WHERE a->>'state' IN ('HELD', 'UNKNOWN')) > 0
                  AND (h.state = 'UNKNOWN' OR count(*) FILTER (WHERE a->>'state' = 'HELD') > 0)
                  AND COALESCE(bool_and(COALESCE(a->>'state' IN ('HELD', 'UNKNOWN', 'SETTLED', 'RELEASED'), false)), false)
                  AND COALESCE(bool_and(
                    CASE WHEN a->>'state' IN ('HELD', 'UNKNOWN') THEN
                      COALESCE(
                        lower(a->>'account_id') = req.account_id::text
                        AND (a->>'currency') = req.currency
                        AND (a->'cell') IN (to_jsonb(req.cell), to_jsonb(req.cell::text))
                        AND jsonb_typeof(a->'held_atoms') = 'string'
                        AND (a->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$',
                        false
                      )
                    ELSE true END
                  ), true)
                FROM jsonb_array_elements(h.supplier_holds) AS a
              ), false)
            ELSE false
          END AS valid_hold,
          CASE
            WHEN jsonb_typeof(h.supplier_holds) = 'array' AND jsonb_array_length(h.supplier_holds) = 1 THEN
              CASE
                WHEN (h.supplier_holds->0->>'state') IN ('HELD', 'UNKNOWN')
                  AND jsonb_typeof(h.supplier_holds->0->'held_atoms') = 'string'
                  AND (h.supplier_holds->0->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$'
                THEN (h.supplier_holds->0->>'held_atoms')::numeric
                ELSE 0
              END
            WHEN jsonb_typeof(h.supplier_holds) = 'array' THEN
              COALESCE((
                SELECT sum(
                  CASE
                    WHEN a->>'state' IN ('HELD', 'UNKNOWN')
                      AND jsonb_typeof(a->'held_atoms') = 'string'
                      AND (a->>'held_atoms') ~ '^(0|[1-9][0-9]{0,37})$'
                    THEN (a->>'held_atoms')::numeric
                    ELSE 0
                  END
                )
                FROM jsonb_array_elements(h.supplier_holds) AS a
              ), 0)
            ELSE 0
          END AS claimed
        FROM public.billing_holds h
        WHERE h.supplier_lease_id = req.lid
          AND h.supplier_lease_id IS NOT NULL
          AND h.state IN ('HELD', 'UNKNOWN')
      ) hc
    ) oh
    WHERE NOT oh.valid_claims
      OR oh.all_claimed > req.rem
      OR oh.other_claimed + req.need > req.rem
    UNION ALL
    SELECT 1
    FROM (
      SELECT DISTINCT s.account_id, s.currency, s.cell
      FROM unnest(v_sl_accts, v_sl_curs, v_sl_cells) AS s(account_id, currency, cell)
    ) sc
    LEFT JOIN public.supplier_cells c
      ON c.account_id = sc.account_id AND c.currency = sc.currency AND c.cell = sc.cell
    CROSS JOIN LATERAL (
      SELECT public.required_supplier_atoms(sc.account_id, sc.currency, sc.cell) AS req_atoms
    ) req
    WHERE c.account_id IS NULL
      OR req.req_atoms IS NULL
      OR c.reserved_atoms < req.req_atoms
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  IF EXISTS (
    WITH wallet_all_leases AS MATERIALIZED (
      SELECT id, wallet_id, remaining_atoms, spent_atoms, spent_lot_id, lot_allocations
      FROM public.wallet_leases
      WHERE wallet_id = ANY(v_w_ids) AND state = 'ACTIVE'
    ), wallet_direct_holds AS MATERIALIZED (
      SELECT wallet_id, held_atoms, credit_atoms, lot_allocations
      FROM public.billing_holds
      WHERE wallet_id = ANY(v_w_ids)
        AND wallet_lease_id IS NULL AND state IN ('HELD', 'UNKNOWN')
    ), wallet_all_allocs AS MATERIALIZED (
      SELECT l.wallet_id, l.id AS lease_id,
        CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (entry->>'lot_id')::uuid END AS lot_id,
        CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string' AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (entry->>'amount_atoms')::numeric END AS atoms,
        (l.id = ANY(v_wl_ids)) AS from_target_remaining
      FROM wallet_all_leases l CROSS JOIN LATERAL jsonb_array_elements(l.lot_allocations) entry
      UNION ALL
      SELECT l.wallet_id, NULL::uuid AS lease_id, l.spent_lot_id AS lot_id, l.spent_atoms AS atoms, false
      FROM wallet_all_leases l WHERE l.spent_atoms > 0 AND l.spent_lot_id IS NOT NULL
      UNION ALL
      SELECT h.wallet_id, NULL::uuid AS lease_id,
        CASE WHEN entry->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
          THEN (entry->>'lot_id')::uuid END AS lot_id,
        CASE WHEN jsonb_typeof(entry->'amount_atoms') = 'string' AND entry->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (entry->>'amount_atoms')::numeric END AS atoms,
        false
      FROM wallet_direct_holds h CROSS JOIN LATERAL jsonb_array_elements(h.lot_allocations) entry
    ), wallet_lease_alloc_sums AS (
      SELECT l.id AS lease_id, l.wallet_id, l.remaining_atoms,
        COALESCE(sum(a.atoms) FILTER (WHERE a.lot_id IS NOT NULL AND a.atoms IS NOT NULL), 0) AS alloc_sum
      FROM wallet_all_leases l
      LEFT JOIN wallet_all_allocs a ON a.lease_id = l.id
      GROUP BY l.id, l.wallet_id, l.remaining_atoms
    ), wallet_lot_obligations AS (
      SELECT wallet_id, lot_id, sum(atoms) AS required_atoms,
        bool_or(from_target_remaining AND atoms > 0) AS needs_unexpired
      FROM wallet_all_allocs
      WHERE lot_id IS NOT NULL AND atoms IS NOT NULL
      GROUP BY wallet_id, lot_id
    ), wallet_obligations AS (
      SELECT w_id AS wallet_id,
        COALESCE((SELECT sum(l.remaining_atoms + l.spent_atoms) FROM wallet_all_leases l WHERE l.wallet_id = w_id), 0)
          + COALESCE((SELECT sum(h.held_atoms - h.credit_atoms) FROM wallet_direct_holds h WHERE h.wallet_id = w_id), 0) AS required_reserved,
        COALESCE((SELECT sum(h.credit_atoms) FROM wallet_direct_holds h WHERE h.wallet_id = w_id), 0) AS required_credit,
        EXISTS (SELECT 1 FROM wallet_all_leases l WHERE l.wallet_id = w_id AND l.spent_atoms > 0 AND l.spent_lot_id IS NULL)
          OR EXISTS (SELECT 1 FROM wallet_lease_alloc_sums ls WHERE ls.wallet_id = w_id AND ls.alloc_sum <> ls.remaining_atoms)
          OR EXISTS (SELECT 1 FROM wallet_all_allocs a WHERE a.wallet_id = w_id AND (a.lot_id IS NULL OR a.atoms IS NULL)) AS invalid
      FROM unnest(v_w_ids) AS s(w_id)
    )
    SELECT 1
    FROM wallet_obligations wo
    JOIN public.wallets w ON w.id = wo.wallet_id
    WHERE wo.invalid
      OR w.reserved_atoms < wo.required_reserved
      OR w.credit_reserved_atoms < wo.required_credit
    UNION ALL
    SELECT 1
    FROM wallet_lot_obligations lo
    LEFT JOIN public.wallet_lots lot ON lot.id = lo.lot_id AND lot.wallet_id = lo.wallet_id
    WHERE lot.id IS NULL
      OR lot.reserved_atoms < lo.required_atoms
      OR (lo.needs_unexpired AND lot.expires_at IS NOT NULL AND lot.expires_at <= v_now)
    UNION ALL
    SELECT 1
    FROM unnest(v_wl_wallet_ids, v_wl_lot_ids, v_wl_needs) AS req(wallet_id, lot_id, need)
    LEFT JOIN public.wallet_lots lot ON lot.id = req.lot_id AND lot.wallet_id = req.wallet_id
    WHERE req.need > 0
      AND (lot.id IS NULL OR (lot.expires_at IS NOT NULL AND lot.expires_at <= v_now))
  ) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  v_renew_cutoff := v_now + (p_renew_threshold - p_now);
  v_next_exp := v_now + (p_next_expires_at - p_now);
  v_ts_bytes := substring(int8send(floor(extract(epoch FROM v_now) * 1000)::bigint) FROM 3 FOR 6);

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
        u.api_key_lease_id,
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
        v_observed_bases,
        v_api_key_lease_ids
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
        api_key_lease_id,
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
        g.total_atoms,
        g.lot_id
      FROM (
        SELECT
          wallet_id,
          wallet_lease_id,
          currency,
          uuid_send(gen_random_uuid()) AS rnd,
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
        g.total_atoms
      FROM (
        SELECT
          supplier_account_id AS account_id,
          sl_currency AS currency,
          uuid_send(gen_random_uuid()) AS rnd,
          sum(supplier_atoms) AS total_atoms
        FROM items
        WHERE supplier_atoms > 0
        GROUP BY supplier_account_id, sl_currency
      ) g
    ),
    upd_kl AS (
      UPDATE public.api_key_leases l
      SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now + interval '2 seconds')
          THEN LEAST(
            GREATEST(l.expires_at, v_next_exp),
            COALESCE(l.window_expires_at, 'infinity'::timestamptz)
          )
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_kl_ids, v_kl_ctids, v_kl_needs) AS req(id, ctid, need)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR (
            l.expires_at < v_renew_cutoff
            AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now + interval '2 seconds')
            AND LEAST(
              GREATEST(l.expires_at, v_next_exp),
              COALESCE(l.window_expires_at, 'infinity'::timestamptz)
            ) > l.expires_at
          )
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_wl AS (
      UPDATE public.wallet_leases l
      SET
        lot_allocations = CASE
          WHEN req.need > 0 THEN
            CASE
              WHEN l.remaining_atoms - req.need > 0 THEN jsonb_build_array(
                jsonb_build_object(
                  'lot_id', req.lot_id::text,
                  'amount_atoms', (l.remaining_atoms - req.need)::text,
                  'expires_at_ms', l.lot_allocations->0->'expires_at_ms'
                )
              )
              ELSE '[]'::jsonb
            END
          ELSE l.lot_allocations
        END,
        remaining_atoms = CASE
          WHEN req.need > 0 THEN l.remaining_atoms - req.need
          ELSE l.remaining_atoms
        END,
        spent_atoms = CASE
          WHEN req.need > 0 THEN l.spent_atoms + req.need
          ELSE l.spent_atoms
        END,
        spent_lot_id = CASE
          WHEN req.need > 0 THEN req.lot_id
          ELSE l.spent_lot_id
        END,
        earliest_lot_expires_at = CASE
          WHEN req.need > 0 AND l.remaining_atoms - req.need = 0 THEN NULL
          ELSE l.earliest_lot_expires_at
        END,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            THEN GREATEST(l.expires_at, v_next_exp)
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_wl_ids, v_wl_ctids, v_wl_needs, v_wl_lot_ids) AS req(id, ctid, need, lot_id)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR l.expires_at < v_renew_cutoff
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_sl AS (
      UPDATE public.supplier_leases l
      SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            THEN GREATEST(l.expires_at, v_next_exp)
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_sl_ids, v_sl_ctids, v_sl_needs) AS req(id, ctid, need)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR l.expires_at < v_renew_cutoff
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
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
        primary_lot_id, lot_allocations, key_spend_counted,
        plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id, observed_basis
      )
      SELECT
        it.charge_id, it.request_id, it.billing_account_id, it.wallet_id, it.api_key_id, it.selected_attempt_id, it.channel_id,
        it.model, it.operation, it.currency, it.billing_price_id, it.cost_version_id,
        it.pricing_override_id, it.discount_numerator, it.discount_denominator,
        it.usage, it.usage_digest,
        it.customer_atoms, it.customer_atoms, 0, it.supplier_atoms, it.supplier_currency,
        CASE WHEN it.customer_atoms > 0 THEN it.lot_id ELSE NULL END,
        '[]'::jsonb,
        (it.api_key_lease_id IS NOT NULL),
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
      ORDER BY it.charge_id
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
          NULL::uuid AS request_id,
          'settle_batch'::text AS reference,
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
          NULL::uuid,
          'settle_batch',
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
          NULL::uuid,
          'supplier_cost_batch:',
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
          NULL::uuid,
          'supplier_cost_batch:',
          'SUPPLIER_COST',
          sg.currency,
          'upstream:expense',
          sg.total_atoms
        FROM sup_groups sg
      ) le
      ORDER BY le.journal_id, le.ordinal
    ),
    ob_items AS MATERIALIZED (
      SELECT
        o.ord,
        o.event_id,
        o.charge_id,
        o.request_id,
        o.billing_account_id,
        o.api_key_id,
        o.selected_attempt_id,
        o.channel_id,
        o.model,
        o.operation,
        o.currency,
        o.pricing_override_id,
        o.usage,
        o.customer_atoms::text AS customer_atoms_text,
        o.supplier_atoms::text AS supplier_atoms_text,
        COALESCE(wa.available_atoms, 0)::text AS balance_text,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN public.outbox_shard(o.billing_account_id) END AS shard,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.event_id), 'base64'), 22), '+/', '-_') END AS event_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.charge_id), 'base64'), 22), '+/', '-_') END AS charge_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.request_id), 'base64'), 22), '+/', '-_') END AS req_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.selected_attempt_id), 'base64'), 22), '+/', '-_') END AS att_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.billing_account_id), 'base64'), 22), '+/', '-_') END AS acct_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) AND o.api_key_id IS NOT NULL THEN translate(left(encode(uuid_send(o.api_key_id), 'base64'), 22), '+/', '-_') END AS key_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.channel_id), 'base64'), 22), '+/', '-_') END AS chan_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) AND o.pricing_override_id IS NOT NULL THEN translate(left(encode(uuid_send(o.pricing_override_id), 'base64'), 22), '+/', '-_') END AS ovr_b64
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
    ),
    ob_dicts AS MATERIALIZED (
      SELECT
        o.shard,
        count(*) AS item_count,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS first_event_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS first_account_id,
        array_agg(DISTINCT o.acct_b64 ORDER BY o.acct_b64) AS accounts,
        array_agg(DISTINCT o.key_b64 ORDER BY o.key_b64) AS keys,
        array_agg(DISTINCT o.chan_b64 ORDER BY o.chan_b64) AS channels,
        array_agg(DISTINCT o.model ORDER BY o.model) AS models,
        array_agg(DISTINCT o.operation ORDER BY o.operation) AS operations,
        array_agg(DISTINCT o.currency ORDER BY o.currency) AS currencies,
        array_agg(DISTINCT o.ovr_b64 ORDER BY o.ovr_b64) AS overrides,
        array_agg(DISTINCT o.balance_text ORDER BY o.balance_text) AS balances,
        array_agg(DISTINCT o.usage ORDER BY o.usage) AS usages
      FROM ob_items o
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY o.shard
    ),
    ob_rows AS (
      SELECT
        o.shard,
        jsonb_agg(
          jsonb_build_array(
            o.event_b64,
            o.charge_b64,
            o.req_b64,
            o.att_b64,
            array_position(d.accounts, o.acct_b64) - 1,
            array_position(d.keys, o.key_b64) - 1,
            array_position(d.channels, o.chan_b64) - 1,
            array_position(d.models, o.model) - 1,
            array_position(d.operations, o.operation) - 1,
            array_position(d.currencies, o.currency) - 1,
            array_position(d.overrides, o.ovr_b64) - 1,
            array_position(d.balances, o.balance_text) - 1,
            array_position(d.usages, o.usage) - 1,
            o.customer_atoms_text,
            o.supplier_atoms_text
          )
          ORDER BY o.ord
        ) AS rows
      FROM ob_items o
      JOIN ob_dicts d ON d.shard = o.shard
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY o.shard
    )
  SELECT
    ob.event_ids,
    ob.kinds,
    ob.request_ids,
    ob.account_ids,
    ob.payloads,
    kl_out.exp,
    kl_out.debited,
    wl_out.exp,
    wl_out.debited,
    sl_out.exp,
    sl_out.debited
  INTO
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads,
    v_kl_exp,
    v_kl_debited,
    v_wl_exp,
    v_wl_debited,
    v_sl_exp,
    v_sl_debited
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
          'customer_atoms', o.customer_atoms_text,
          'funded_atoms', o.customer_atoms_text,
          'debt_atoms', '0',
          'supplier_cost_atoms', o.supplier_atoms_text,
          'outcome', 'SETTLED',
          'wallet_available_atoms', o.balance_text
        ) AS payload
      FROM ob_items o
      WHERE NOT COALESCE(p_coalesce_outbox, false)
      UNION ALL
      SELECT
        d.shard::bigint AS ord_key,
        d.first_event_id AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        d.first_account_id AS billing_account_id,
        jsonb_build_object(
          'version', 2,
          'count', d.item_count,
          'dict', jsonb_build_object(
            'accounts', to_jsonb(d.accounts),
            'keys', to_jsonb(d.keys),
            'channels', to_jsonb(d.channels),
            'models', to_jsonb(d.models),
            'operations', to_jsonb(d.operations),
            'currencies', to_jsonb(d.currencies),
            'overrides', to_jsonb(d.overrides),
            'balances', to_jsonb(d.balances),
            'usages', to_jsonb(d.usages)
          ),
          'rows', r.rows
        ) AS payload
      FROM ob_dicts d
      JOIN ob_rows r ON r.shard = d.shard
    ) s
  ) ob
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_kl
  ) kl_out
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_wl
  ) wl_out
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_sl
  ) sl_out;

  IF v_kl_debited <> v_kl_pos_count OR v_wl_debited <> v_wl_pos_count OR v_sl_debited <> v_sl_pos_count THEN
    RAISE EXCEPTION 'commit_leased_batch lease update mismatch' USING ERRCODE = '40001';
  END IF;

  PERFORM public.publish_outbox_batch(
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads
  );

  RETURN jsonb_build_object(
    'fast', true,
    'wl_expiries', v_wl_exp,
    'sl_expiries', v_sl_exp,
    'kl_expiries', v_kl_exp
  );
END;
$$;

DROP FUNCTION IF EXISTS public.commit_leased_fast_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamp with time zone, timestamp with time zone, timestamp with time zone,
  boolean, boolean[]
);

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
  p_observed_bases boolean[] DEFAULT NULL,
  p_api_key_lease_ids uuid[] DEFAULT NULL
) RETURNS jsonb
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_item_count INTEGER;
  v_needs_slow BOOLEAN;
  v_observed_bases BOOLEAN[];
  v_api_key_lease_ids UUID[];
  v_now TIMESTAMP WITH TIME ZONE;
  v_renew_cutoff TIMESTAMP WITH TIME ZONE;
  v_next_exp TIMESTAMP WITH TIME ZONE;
  v_kl_pos_count INTEGER;
  v_wl_pos_count INTEGER;
  v_sl_pos_count INTEGER;
  v_kl_debited INTEGER;
  v_wl_debited INTEGER;
  v_sl_debited INTEGER;
  v_kl_exp JSONB;
  v_wl_exp JSONB;
  v_sl_exp JSONB;
  v_ts_bytes BYTEA;
  v_kl_ids UUID[];
  v_kl_needs NUMERIC[];
  v_kl_ctids TID[];
  v_wl_ids UUID[];
  v_wl_needs NUMERIC[];
  v_wl_ctids TID[];
  v_wl_lot_ids UUID[];
  v_sl_ids UUID[];
  v_sl_needs NUMERIC[];
  v_sl_ctids TID[];
  v_sl_accts UUID[];
  v_sl_curs TEXT[];
  v_unleased_key_ids UUID[];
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
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb, 'kl_expiries', '{}'::jsonb);
  END IF;
  v_item_count := cardinality(p_request_ids);
  IF v_item_count = 0 THEN
    RETURN jsonb_build_object('fast', true, 'wl_expiries', '{}'::jsonb, 'sl_expiries', '{}'::jsonb, 'kl_expiries', '{}'::jsonb);
  END IF;
  IF p_observed_bases IS NOT NULL AND cardinality(p_observed_bases) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_fast_batch observed_bases array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF p_api_key_lease_ids IS NOT NULL AND cardinality(p_api_key_lease_ids) IS DISTINCT FROM v_item_count THEN
    RAISE EXCEPTION 'commit_leased_fast_batch api_key_lease_ids array length mismatch' USING ERRCODE = '2202E';
  END IF;
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RETURN jsonb_build_object('fast', false);
  END IF;
  v_observed_bases := COALESCE(p_observed_bases, array_fill(false, ARRAY[v_item_count]));
  v_api_key_lease_ids := COALESCE(p_api_key_lease_ids, array_fill(NULL::uuid, ARRAY[v_item_count]));

  WITH base AS MATERIALIZED (
    SELECT
      x.request_id,
      x.wallet_id,
      x.api_key_id,
      x.api_key_lease_id,
      x.wallet_lease_id,
      x.supplier_lease_id,
      x.customer_atoms,
      x.supplier_atoms
    FROM unnest(
      p_request_ids,
      p_wallet_ids,
      p_api_key_ids,
      v_api_key_lease_ids,
      p_wallet_lease_ids,
      p_supplier_lease_ids,
      p_customer_atoms,
      p_supplier_atoms
    ) AS x(request_id, wallet_id, api_key_id, api_key_lease_id, wallet_lease_id, supplier_lease_id, customer_atoms, supplier_atoms)
  ),
  kl_agg AS (
    SELECT api_key_lease_id AS id, sum(customer_atoms) AS need
    FROM base
    WHERE api_key_lease_id IS NOT NULL
    GROUP BY api_key_lease_id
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
    kl.ids,
    kl.needs,
    kl.pos_count,
    wl.ids,
    wl.needs,
    wl.pos_count,
    sl.ids,
    sl.needs,
    sl.pos_count,
    s.w_ids,
    s.unleased_key_ids,
    s.needs_slow
  INTO
    v_kl_ids,
    v_kl_needs,
    v_kl_pos_count,
    v_wl_ids,
    v_wl_needs,
    v_wl_pos_count,
    v_sl_ids,
    v_sl_needs,
    v_sl_pos_count,
    v_w_ids,
    v_unleased_key_ids,
    v_needs_slow
  FROM (
    SELECT
      COALESCE(array_agg(id ORDER BY id), '{}'::uuid[]) AS ids,
      COALESCE(array_agg(need ORDER BY id), '{}'::numeric[]) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM kl_agg
  ) kl
  CROSS JOIN (
    SELECT
      array_agg(id ORDER BY id) AS ids,
      array_agg(need ORDER BY id) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM wl_agg
  ) wl
  CROSS JOIN (
    SELECT
      array_agg(id ORDER BY id) AS ids,
      array_agg(need ORDER BY id) AS needs,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS pos_count
    FROM sl_agg
  ) sl
  CROSS JOIN (
    SELECT
      array_agg(DISTINCT b.wallet_id ORDER BY b.wallet_id) AS w_ids,
      COALESCE(
        array_agg(DISTINCT b.api_key_id ORDER BY b.api_key_id)
          FILTER (WHERE b.api_key_id IS NOT NULL AND b.api_key_lease_id IS NULL),
        '{}'::uuid[]
      ) AS unleased_key_ids,
      (count(DISTINCT b.request_id) <> v_item_count)
        OR COALESCE(
          bool_or(
            b.customer_atoms IS NULL
              OR b.supplier_atoms IS NULL
              OR b.customer_atoms < 0
              OR b.supplier_atoms < 0
              OR b.wallet_id IS NULL
              OR b.wallet_lease_id IS NULL
              OR b.supplier_lease_id IS NULL
          ),
          false
        )
        OR COALESCE(bool_or(b.api_key_lease_id IS NOT NULL AND b.api_key_id IS NULL), false) AS needs_slow
    FROM base b
  ) s;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  PERFORM CASE
    WHEN tier = 1 THEN pg_advisory_xact_lock_shared(88421007, slot)
    ELSE pg_advisory_xact_lock(ns, slot)
  END
  FROM (
    SELECT 1 AS tier, 88421007 AS ns, slot
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_unleased_key_ids) AS t(id) WHERE id IS NOT NULL) s1
    UNION ALL
    SELECT 2, 88421006, slot
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_kl_ids) AS t(id) WHERE id IS NOT NULL) s2
    UNION ALL
    SELECT 3, 88421004, slot
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_wl_ids) AS t(id) WHERE id IS NOT NULL) s3
    UNION ALL
    SELECT 4, 88421005, slot
    FROM (SELECT DISTINCT hashtext(id::text) AS slot FROM unnest(v_sl_ids) AS t(id) WHERE id IS NOT NULL) s4
    ORDER BY 1, 3
  ) locks;

  LOCK TABLE public.billing_holds IN ROW EXCLUSIVE MODE;

  v_now := clock_timestamp();

  WITH
    kl_r AS MATERIALIZED (
      SELECT
        req.ord,
        req.id,
        req.need,
        l.ctid,
        l.api_key_id,
        l.billing_account_id,
        l.remaining_atoms
      FROM unnest(v_kl_ids, v_kl_needs) WITH ORDINALITY AS req(id, need, ord)
      CROSS JOIN LATERAL (
        SELECT
          kl0.ctid,
          kl0.api_key_id,
          kl0.billing_account_id,
          kl0.remaining_atoms,
          kl0.state,
          kl0.expires_at,
          kl0.window_expires_at
        FROM public.api_key_leases kl0
        WHERE kl0.id = req.id
        LIMIT 1
      ) l
      WHERE l.state = 'ACTIVE'
        AND l.expires_at > v_now
        AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now)
        AND l.remaining_atoms >= req.need
    ),
    wl_r AS MATERIALIZED (
      SELECT
        req.ord,
        req.id,
        req.need,
        l.ctid,
        l.wallet_id,
        l.currency,
        l.remaining_atoms,
        l.single_lot_id
      FROM unnest(v_wl_ids, v_wl_needs) WITH ORDINALITY AS req(id, need, ord)
      CROSS JOIN LATERAL (
        SELECT
          wl0.ctid,
          wl0.wallet_id,
          wl0.currency,
          wl0.remaining_atoms,
          wl0.state,
          wl0.expires_at,
          wl0.earliest_lot_expires_at,
          wl0.spent_lot_id,
          wl0.lot_allocations,
          CASE
            WHEN req.need > 0 THEN
              CASE
                WHEN jsonb_typeof(wl0.lot_allocations) = 'array' THEN
                  CASE
                    WHEN jsonb_array_length(wl0.lot_allocations) = 1
                      AND wl0.lot_allocations->0->>'lot_id' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$'
                    THEN (wl0.lot_allocations->0->>'lot_id')::uuid
                  END
              END
          END AS single_lot_id
        FROM public.wallet_leases wl0
        WHERE wl0.id = req.id
        LIMIT 1
      ) l
      WHERE l.state = 'ACTIVE'
        AND l.expires_at > v_now
        AND (l.earliest_lot_expires_at IS NULL OR l.earliest_lot_expires_at > v_now)
        AND (
          req.need = 0
          OR (
            l.remaining_atoms >= req.need
            AND l.single_lot_id IS NOT NULL
            AND (
              CASE
                WHEN jsonb_typeof(l.lot_allocations->0->'amount_atoms') = 'string'
                  AND l.lot_allocations->0->>'amount_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                THEN (l.lot_allocations->0->>'amount_atoms')::numeric
              END
            ) = l.remaining_atoms
            AND (l.spent_lot_id IS NULL OR l.spent_lot_id = l.single_lot_id)
          )
        )
    ),
    sl_r AS MATERIALIZED (
      SELECT
        req.ord,
        req.id,
        req.need,
        l.ctid,
        l.account_id,
        l.currency,
        l.remaining_atoms
      FROM unnest(v_sl_ids, v_sl_needs) WITH ORDINALITY AS req(id, need, ord)
      CROSS JOIN LATERAL (
        SELECT sl0.ctid, sl0.account_id, sl0.currency, sl0.remaining_atoms, sl0.state, sl0.expires_at
        FROM public.supplier_leases sl0
        WHERE sl0.id = req.id
        LIMIT 1
      ) l
      WHERE l.state = 'ACTIVE'
        AND l.expires_at > v_now
        AND l.remaining_atoms >= req.need
    ),
    w_r AS MATERIALIZED (
      SELECT
        w0.id,
        w0.freeze_reason,
        w0.debt_atoms,
        w0.currency,
        w0.available_atoms,
        w0.billing_account_id
      FROM unnest(v_w_ids) AS req(id)
      CROSS JOIN LATERAL (
        SELECT w1.id, w1.freeze_reason, w1.debt_atoms, w1.currency, w1.available_atoms, w1.billing_account_id
        FROM public.wallets w1
        WHERE w1.id = req.id
        LIMIT 1
      ) w0
    )
  SELECT
    kl.ctids,
    wl.ctids,
    wl.lot_ids,
    sl.ctids,
    sl.accts,
    sl.curs,
    w.avail_ids,
    w.avail_atoms,
    (kl.matched <> cardinality(v_kl_ids))
      OR (wl.matched <> cardinality(v_wl_ids))
      OR (sl.matched <> cardinality(v_sl_ids))
      OR w.needs_slow
      OR EXISTS (SELECT 1 FROM public.inference_risk_limits WHERE mode = 'ENFORCE')
      OR EXISTS (
        SELECT 1
        FROM unnest(p_request_ids) AS req(id)
        CROSS JOIN LATERAL (
          SELECT 1 FROM public.billing_holds h WHERE h.request_id = req.id LIMIT 1
        ) hit
        UNION ALL
        SELECT 1
        FROM unnest(p_request_ids) AS req(id)
        CROSS JOIN LATERAL (
          SELECT 1 FROM public.billing_charges c WHERE c.request_id = req.id LIMIT 1
        ) hit
        UNION ALL
        SELECT 1
        FROM (SELECT DISTINCT id FROM unnest(p_billing_account_ids) AS u(id)) req
        CROSS JOIN LATERAL (
          SELECT 1 FROM public.enterprise_accounts e WHERE e.billing_account_id = req.id LIMIT 1
        ) hit
        UNION ALL
        SELECT 1
        FROM (
          SELECT DISTINCT u.api_key_id, u.billing_account_id
          FROM unnest(p_api_key_ids, p_billing_account_ids, v_api_key_lease_ids)
            AS u(api_key_id, billing_account_id, api_key_lease_id)
          WHERE cardinality(v_unleased_key_ids) > 0
            AND u.api_key_id IS NOT NULL
            AND u.api_key_lease_id IS NULL
        ) req
        LEFT JOIN LATERAL (
          SELECT ak.id, ak.billing_account_id, ak.spend_limit_atoms
          FROM public.api_keys ak
          WHERE ak.id = req.api_key_id
          LIMIT 1
        ) k ON true
        WHERE k.id IS NULL
          OR k.billing_account_id IS DISTINCT FROM req.billing_account_id
          OR k.spend_limit_atoms IS NOT NULL
        UNION ALL
        SELECT 1
        FROM (SELECT DISTINCT account_id FROM sl_r) req_a
        LEFT JOIN LATERAL (
          SELECT a0.id, a0.state FROM public.upstream_accounts a0 WHERE a0.id = req_a.account_id LIMIT 1
        ) a ON true
        WHERE a.id IS NULL OR a.state <> 'ACTIVE'
        UNION ALL
        SELECT 1
        FROM unnest(
          p_billing_account_ids,
          p_wallet_ids,
          p_api_key_ids,
          v_api_key_lease_ids,
          p_wallet_lease_ids,
          p_supplier_lease_ids,
          p_currencies,
          p_supplier_currencies
        ) AS u(
          billing_account_id,
          wallet_id,
          api_key_id,
          api_key_lease_id,
          wallet_lease_id,
          supplier_lease_id,
          currency,
          supplier_currency
        )
        LEFT JOIN wl_r wl ON wl.id = u.wallet_lease_id
        LEFT JOIN w_r w ON w.id = u.wallet_id
        LEFT JOIN sl_r sl ON sl.id = u.supplier_lease_id
        LEFT JOIN kl_r kl ON kl.id = u.api_key_lease_id
        WHERE wl.wallet_id IS DISTINCT FROM u.wallet_id
          OR wl.currency IS DISTINCT FROM u.currency
          OR w.billing_account_id IS DISTINCT FROM u.billing_account_id
          OR w.currency IS DISTINCT FROM u.currency
          OR sl.currency IS DISTINCT FROM u.supplier_currency
          OR (
            u.api_key_lease_id IS NOT NULL
            AND (
              kl.id IS NULL
              OR kl.api_key_id IS DISTINCT FROM u.api_key_id
              OR kl.billing_account_id IS DISTINCT FROM u.billing_account_id
            )
          )
        UNION ALL
        SELECT 1
        FROM wl_r req
        LEFT JOIN LATERAL (
          SELECT lot0.id, lot0.expires_at
          FROM public.wallet_lots lot0
          WHERE req.need > 0 AND lot0.id = req.single_lot_id AND lot0.wallet_id = req.wallet_id
          LIMIT 1
        ) lot ON true
        WHERE req.need > 0
          AND (lot.id IS NULL OR (lot.expires_at IS NOT NULL AND lot.expires_at <= v_now))
        UNION ALL
        SELECT 1
        FROM kl_r req
        CROSS JOIN LATERAL (
          SELECT COALESCE(sum(h.held_atoms), 0) AS claimed
          FROM public.billing_holds h
          WHERE h.api_key_lease_id = req.id
            AND h.api_key_lease_id IS NOT NULL
            AND h.state IN ('HELD', 'UNKNOWN')
        ) oh
        WHERE oh.claimed + req.need > req.remaining_atoms
        UNION ALL
        SELECT 1
        FROM wl_r req
        CROSS JOIN LATERAL (
          SELECT COALESCE(sum(h.held_atoms), 0) AS claimed
          FROM public.billing_holds h
          WHERE h.wallet_lease_id = req.id
            AND h.wallet_lease_id IS NOT NULL
            AND h.state IN ('HELD', 'UNKNOWN')
        ) oh
        WHERE oh.claimed + req.need > req.remaining_atoms
        UNION ALL
        SELECT 1
        FROM sl_r req
        CROSS JOIN LATERAL (
          SELECT COALESCE(sum(
            CASE
              WHEN jsonb_array_length(h.supplier_holds) = 1 THEN
                CASE
                  WHEN h.supplier_holds->0->>'state' IN ('HELD', 'UNKNOWN') THEN
                    CASE
                      WHEN jsonb_typeof(h.supplier_holds->0->'held_atoms') = 'string'
                        AND h.supplier_holds->0->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                      THEN (h.supplier_holds->0->>'held_atoms')::numeric
                      ELSE req.remaining_atoms + 1
                    END
                  WHEN h.supplier_holds->0->>'state' IN ('SETTLED', 'RELEASED') THEN 0
                  ELSE req.remaining_atoms + 1
                END
              WHEN jsonb_array_length(h.supplier_holds) = 0 THEN 0
              ELSE COALESCE((
                SELECT sum(
                  CASE
                    WHEN a->>'state' IN ('HELD', 'UNKNOWN') THEN
                      CASE
                        WHEN jsonb_typeof(a->'held_atoms') = 'string'
                          AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
                        THEN (a->>'held_atoms')::numeric
                        ELSE req.remaining_atoms + 1
                      END
                    WHEN a->>'state' IN ('SETTLED', 'RELEASED') THEN 0
                    ELSE req.remaining_atoms + 1
                  END
                )
                FROM jsonb_array_elements(h.supplier_holds) AS a
              ), 0)
            END
          ), 0) AS claimed
          FROM public.billing_holds h
          WHERE h.supplier_lease_id = req.id
            AND h.supplier_lease_id IS NOT NULL
            AND h.state IN ('HELD', 'UNKNOWN')
        ) oh
        WHERE oh.claimed + req.need > req.remaining_atoms
      )
  INTO
    v_kl_ctids,
    v_wl_ctids,
    v_wl_lot_ids,
    v_sl_ctids,
    v_sl_accts,
    v_sl_curs,
    v_w_avail_ids,
    v_w_avail_atoms,
    v_needs_slow
  FROM (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(ctid ORDER BY ord), '{}'::tid[]) AS ctids
    FROM kl_r
  ) kl
  CROSS JOIN (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(ctid ORDER BY ord), '{}'::tid[]) AS ctids,
      COALESCE(array_agg(single_lot_id ORDER BY ord), '{}'::uuid[]) AS lot_ids
    FROM wl_r
  ) wl
  CROSS JOIN (
    SELECT
      count(*)::integer AS matched,
      COALESCE(array_agg(ctid ORDER BY ord), '{}'::tid[]) AS ctids,
      COALESCE(array_agg(account_id ORDER BY ord), '{}'::uuid[]) AS accts,
      COALESCE(array_agg(currency ORDER BY ord), '{}'::text[]) AS curs
    FROM sl_r
  ) sl
  CROSS JOIN (
    SELECT
      (count(*) <> cardinality(v_w_ids))
        OR COALESCE(bool_or(freeze_reason IS NOT NULL OR debt_atoms > 0 OR currency = 'POINTS'), false) AS needs_slow,
      COALESCE(array_agg(id), '{}'::uuid[]) AS avail_ids,
      COALESCE(array_agg(available_atoms), '{}'::numeric[]) AS avail_atoms
    FROM w_r
  ) w;

  IF COALESCE(v_needs_slow, true) THEN
    RETURN jsonb_build_object('fast', false);
  END IF;

  v_renew_cutoff := v_now + (p_renew_threshold - p_now);
  v_next_exp := v_now + (p_next_expires_at - p_now);
  v_ts_bytes := substring(int8send(floor(extract(epoch FROM v_now) * 1000)::bigint) FROM 3 FOR 6);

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
        u.api_key_lease_id,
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
        v_observed_bases,
        v_api_key_lease_ids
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
        api_key_lease_id,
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
        g.total_atoms,
        g.lot_id
      FROM (
        SELECT
          wallet_id,
          wallet_lease_id,
          currency,
          uuid_send(gen_random_uuid()) AS rnd,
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
        g.total_atoms
      FROM (
        SELECT
          supplier_account_id AS account_id,
          sl_currency AS currency,
          uuid_send(gen_random_uuid()) AS rnd,
          sum(supplier_atoms) AS total_atoms
        FROM items
        WHERE supplier_atoms > 0
        GROUP BY supplier_account_id, sl_currency
      ) g
    ),
    upd_kl AS (
      UPDATE public.api_key_leases l
      SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now + interval '2 seconds')
          THEN LEAST(
            GREATEST(l.expires_at, v_next_exp),
            COALESCE(l.window_expires_at, 'infinity'::timestamptz)
          )
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_kl_ids, v_kl_ctids, v_kl_needs) AS req(id, ctid, need)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR (
            l.expires_at < v_renew_cutoff
            AND (l.window_expires_at IS NULL OR l.window_expires_at > v_now + interval '2 seconds')
            AND LEAST(
              GREATEST(l.expires_at, v_next_exp),
              COALESCE(l.window_expires_at, 'infinity'::timestamptz)
            ) > l.expires_at
          )
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_wl AS (
      UPDATE public.wallet_leases l
      SET
        lot_allocations = CASE
          WHEN req.need > 0 THEN
            CASE
              WHEN l.remaining_atoms - req.need > 0 THEN jsonb_build_array(
                jsonb_build_object(
                  'lot_id', req.lot_id::text,
                  'amount_atoms', (l.remaining_atoms - req.need)::text,
                  'expires_at_ms', l.lot_allocations->0->'expires_at_ms'
                )
              )
              ELSE '[]'::jsonb
            END
          ELSE l.lot_allocations
        END,
        remaining_atoms = CASE
          WHEN req.need > 0 THEN l.remaining_atoms - req.need
          ELSE l.remaining_atoms
        END,
        spent_atoms = CASE
          WHEN req.need > 0 THEN l.spent_atoms + req.need
          ELSE l.spent_atoms
        END,
        spent_lot_id = CASE
          WHEN req.need > 0 THEN req.lot_id
          ELSE l.spent_lot_id
        END,
        earliest_lot_expires_at = CASE
          WHEN req.need > 0 AND l.remaining_atoms - req.need = 0 THEN NULL
          ELSE l.earliest_lot_expires_at
        END,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            THEN GREATEST(l.expires_at, v_next_exp)
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_wl_ids, v_wl_ctids, v_wl_needs, v_wl_lot_ids) AS req(id, ctid, need, lot_id)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR l.expires_at < v_renew_cutoff
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    upd_sl AS (
      UPDATE public.supplier_leases l
      SET
        remaining_atoms = l.remaining_atoms - req.need,
        spent_atoms = l.spent_atoms + req.need,
        expires_at = CASE
          WHEN l.expires_at < v_renew_cutoff
            THEN GREATEST(l.expires_at, v_next_exp)
          ELSE l.expires_at
        END,
        updated_at = now()
      FROM unnest(v_sl_ids, v_sl_ctids, v_sl_needs) AS req(id, ctid, need)
      WHERE l.ctid = req.ctid
        AND l.id = req.id
        AND l.state = 'ACTIVE'
        AND l.remaining_atoms >= req.need
        AND (
          req.need > 0
          OR l.expires_at < v_renew_cutoff
        )
      RETURNING
        l.id,
        req.need,
        (extract(epoch FROM l.expires_at) * 1000)::bigint AS expires_ms
    ),
    ins_ch AS (
      INSERT INTO public.billing_charges (
        id, request_id, billing_account_id, wallet_id, api_key_id, selected_attempt_id, channel_id,
        model, operation, currency, billing_price_id, cost_version_id,
        pricing_override_id, discount_numerator, discount_denominator,
        usage, usage_digest,
        customer_atoms, funded_atoms, debt_atoms, supplier_cost_atoms, supplier_currency,
        primary_lot_id, lot_allocations, key_spend_counted,
        plugin_audit, charge_policy, outcome, customer_journal_id, supplier_journal_id, observed_basis
      )
      SELECT
        it.charge_id, it.request_id, it.billing_account_id, it.wallet_id, it.api_key_id, it.selected_attempt_id, it.channel_id,
        it.model, it.operation, it.currency, it.billing_price_id, it.cost_version_id,
        it.pricing_override_id, it.discount_numerator, it.discount_denominator,
        it.usage, it.usage_digest,
        it.customer_atoms, it.customer_atoms, 0, it.supplier_atoms, it.supplier_currency,
        CASE WHEN it.customer_atoms > 0 THEN it.lot_id ELSE NULL END,
        '[]'::jsonb,
        (it.api_key_lease_id IS NOT NULL),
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
      ORDER BY it.charge_id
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
          NULL::uuid AS request_id,
          'settle_batch'::text AS reference,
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
          NULL::uuid,
          'settle_batch',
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
          NULL::uuid,
          'supplier_cost_batch:',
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
          NULL::uuid,
          'supplier_cost_batch:',
          'SUPPLIER_COST',
          sg.currency,
          'upstream:expense',
          sg.total_atoms
        FROM sup_groups sg
      ) le
      ORDER BY le.journal_id, le.ordinal
    ),
    ob_items AS MATERIALIZED (
      SELECT
        o.ord,
        o.event_id,
        o.charge_id,
        o.request_id,
        o.billing_account_id,
        o.api_key_id,
        o.selected_attempt_id,
        o.channel_id,
        o.model,
        o.operation,
        o.currency,
        o.pricing_override_id,
        o.usage,
        o.customer_atoms::text AS customer_atoms_text,
        o.supplier_atoms::text AS supplier_atoms_text,
        COALESCE(wa.available_atoms, 0)::text AS balance_text,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN public.outbox_shard(o.billing_account_id) END AS shard,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.event_id), 'base64'), 22), '+/', '-_') END AS event_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.charge_id), 'base64'), 22), '+/', '-_') END AS charge_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.request_id), 'base64'), 22), '+/', '-_') END AS req_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.selected_attempt_id), 'base64'), 22), '+/', '-_') END AS att_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.billing_account_id), 'base64'), 22), '+/', '-_') END AS acct_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) AND o.api_key_id IS NOT NULL THEN translate(left(encode(uuid_send(o.api_key_id), 'base64'), 22), '+/', '-_') END AS key_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) THEN translate(left(encode(uuid_send(o.channel_id), 'base64'), 22), '+/', '-_') END AS chan_b64,
        CASE WHEN COALESCE(p_coalesce_outbox, false) AND o.pricing_override_id IS NOT NULL THEN translate(left(encode(uuid_send(o.pricing_override_id), 'base64'), 22), '+/', '-_') END AS ovr_b64
      FROM items o
      LEFT JOIN unnest(v_w_avail_ids, v_w_avail_atoms) AS wa(id, available_atoms) ON wa.id = o.wallet_id
    ),
    ob_dicts AS MATERIALIZED (
      SELECT
        o.shard,
        count(*) AS item_count,
        (array_agg(o.event_id ORDER BY o.ord))[1] AS first_event_id,
        (array_agg(o.billing_account_id ORDER BY o.ord))[1] AS first_account_id,
        array_agg(DISTINCT o.acct_b64 ORDER BY o.acct_b64) AS accounts,
        array_agg(DISTINCT o.key_b64 ORDER BY o.key_b64) AS keys,
        array_agg(DISTINCT o.chan_b64 ORDER BY o.chan_b64) AS channels,
        array_agg(DISTINCT o.model ORDER BY o.model) AS models,
        array_agg(DISTINCT o.operation ORDER BY o.operation) AS operations,
        array_agg(DISTINCT o.currency ORDER BY o.currency) AS currencies,
        array_agg(DISTINCT o.ovr_b64 ORDER BY o.ovr_b64) AS overrides,
        array_agg(DISTINCT o.balance_text ORDER BY o.balance_text) AS balances,
        array_agg(DISTINCT o.usage ORDER BY o.usage) AS usages
      FROM ob_items o
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY o.shard
    ),
    ob_rows AS (
      SELECT
        o.shard,
        jsonb_agg(
          jsonb_build_array(
            o.event_b64,
            o.charge_b64,
            o.req_b64,
            o.att_b64,
            array_position(d.accounts, o.acct_b64) - 1,
            array_position(d.keys, o.key_b64) - 1,
            array_position(d.channels, o.chan_b64) - 1,
            array_position(d.models, o.model) - 1,
            array_position(d.operations, o.operation) - 1,
            array_position(d.currencies, o.currency) - 1,
            array_position(d.overrides, o.ovr_b64) - 1,
            array_position(d.balances, o.balance_text) - 1,
            array_position(d.usages, o.usage) - 1,
            o.customer_atoms_text,
            o.supplier_atoms_text
          )
          ORDER BY o.ord
        ) AS rows
      FROM ob_items o
      JOIN ob_dicts d ON d.shard = o.shard
      WHERE COALESCE(p_coalesce_outbox, false)
      GROUP BY o.shard
    )
  SELECT
    ob.event_ids,
    ob.kinds,
    ob.request_ids,
    ob.account_ids,
    ob.payloads,
    kl_out.exp,
    kl_out.debited,
    wl_out.exp,
    wl_out.debited,
    sl_out.exp,
    sl_out.debited
  INTO
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads,
    v_kl_exp,
    v_kl_debited,
    v_wl_exp,
    v_wl_debited,
    v_sl_exp,
    v_sl_debited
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
          'customer_atoms', o.customer_atoms_text,
          'funded_atoms', o.customer_atoms_text,
          'debt_atoms', '0',
          'supplier_cost_atoms', o.supplier_atoms_text,
          'outcome', 'SETTLED',
          'wallet_available_atoms', o.balance_text
        ) AS payload
      FROM ob_items o
      WHERE NOT COALESCE(p_coalesce_outbox, false)
      UNION ALL
      SELECT
        d.shard::bigint AS ord_key,
        d.first_event_id AS event_id,
        'billing.settled_batch'::text AS kind,
        NULL::uuid AS request_id,
        d.first_account_id AS billing_account_id,
        jsonb_build_object(
          'version', 2,
          'count', d.item_count,
          'dict', jsonb_build_object(
            'accounts', to_jsonb(d.accounts),
            'keys', to_jsonb(d.keys),
            'channels', to_jsonb(d.channels),
            'models', to_jsonb(d.models),
            'operations', to_jsonb(d.operations),
            'currencies', to_jsonb(d.currencies),
            'overrides', to_jsonb(d.overrides),
            'balances', to_jsonb(d.balances),
            'usages', to_jsonb(d.usages)
          ),
          'rows', r.rows
        ) AS payload
      FROM ob_dicts d
      JOIN ob_rows r ON r.shard = d.shard
    ) s
  ) ob
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_kl
  ) kl_out
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_wl
  ) wl_out
  CROSS JOIN (
    SELECT
      COALESCE(jsonb_object_agg(id::text, expires_ms), '{}'::jsonb) AS exp,
      COALESCE(count(*) FILTER (WHERE need > 0), 0)::integer AS debited
    FROM upd_sl
  ) sl_out;

  IF v_kl_debited <> v_kl_pos_count OR v_wl_debited <> v_wl_pos_count OR v_sl_debited <> v_sl_pos_count THEN
    RAISE EXCEPTION 'commit_leased_fast_batch lease update mismatch' USING ERRCODE = '40001';
  END IF;

  PERFORM public.publish_outbox_batch(
    v_ob_event_ids,
    v_ob_kinds,
    v_ob_request_ids,
    v_ob_account_ids,
    v_ob_payloads
  );

  RETURN jsonb_build_object(
    'fast', true,
    'wl_expiries', v_wl_exp,
    'sl_expiries', v_sl_exp,
    'kl_expiries', v_kl_exp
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
    c.funded_atoms,
    c.primary_lot_id,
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
    IF COALESCE(v_charge.lot_allocations, '[]'::jsonb) = '[]'::jsonb
      AND v_charge.primary_lot_id IS NOT NULL
      AND v_charge.funded_atoms > 0
    THEN
      v_lots := jsonb_build_array(
        jsonb_build_object(
          'lot_id', v_charge.primary_lot_id::text,
          'amount_atoms', v_charge.funded_atoms::text
        )
      );
    ELSE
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
    END IF;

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
        AND (
          h.state = 'RELEASED'
          OR (h.key_reserved_atoms = 0 AND h.api_key_lease_id IS NULL)
          OR EXISTS (
            SELECT 1
            FROM public.billing_charges c
            WHERE c.request_id = h.request_id AND c.key_spend_counted
          )
        )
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

REVOKE ALL ON TABLE public.api_key_leases FROM PUBLIC;

REVOKE ALL ON FUNCTION public.acquire_leased_holds(
  text, uuid[], uuid[],
  uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[], text[], uuid[], uuid[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commit_leased_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamptz, timestamptz, timestamptz, boolean, boolean[], uuid[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.commit_leased_fast_batch(
  uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
  uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
  text[], text[], numeric[], numeric[], text[], text[], text[],
  timestamptz, timestamptz, timestamptz, boolean, boolean[], uuid[]
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.open_settled_delivery_review(
  uuid, jsonb
) FROM PUBLIC;

REVOKE ALL ON FUNCTION public.prune_ledger_hot_tables(
  timestamptz, timestamptz, timestamptz, integer
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_data') THEN
    GRANT SELECT, INSERT ON public.api_key_leases TO stg_data;
    GRANT UPDATE (state, remaining_atoms, spent_atoms, expires_at, updated_at)
      ON public.api_key_leases TO stg_data;
    GRANT UPDATE (api_key_lease_id) ON public.billing_holds TO stg_data;
    GRANT EXECUTE ON FUNCTION public.acquire_leased_holds(
      text, uuid[], uuid[],
      uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      text[], text[], text[], numeric[], text[], uuid[], uuid[], timestamptz[], text[], uuid[], uuid[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.commit_leased_batch(
      uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
      text[], text[], numeric[], numeric[], text[], text[], text[],
      timestamptz, timestamptz, timestamptz, boolean, boolean[], uuid[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.commit_leased_fast_batch(
      uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], uuid[], numeric[], numeric[],
      uuid[], uuid[], uuid[], uuid[], text[], text[], text[], uuid[], uuid[],
      text[], text[], numeric[], numeric[], text[], text[], text[],
      timestamptz, timestamptz, timestamptz, boolean, boolean[], uuid[]
    ) TO stg_data;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_data;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_control') THEN
    GRANT SELECT ON public.api_key_leases TO stg_control;
    GRANT UPDATE (state, remaining_atoms, spent_atoms, expires_at, updated_at)
      ON public.api_key_leases TO stg_control;
    GRANT UPDATE (api_key_lease_id) ON public.billing_holds TO stg_control;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_control;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_worker') THEN
    GRANT SELECT ON public.api_key_leases TO stg_worker;
    GRANT UPDATE (state, remaining_atoms, spent_atoms, expires_at, updated_at)
      ON public.api_key_leases TO stg_worker;
    GRANT UPDATE (api_key_lease_id, key_reserved_atoms) ON public.billing_holds TO stg_worker;
    GRANT UPDATE (primary_lot_id) ON public.billing_charges TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.open_settled_delivery_review(
      uuid, jsonb
    ) TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.prune_ledger_hot_tables(
      timestamptz, timestamptz, timestamptz, integer
    ) TO stg_worker;
  END IF;
END
$$;
