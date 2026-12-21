SET LOCAL statement_timeout = '15min';

LOCK TABLE public.billing_charges, public.async_tasks, public.billing_charge_settlement_bases, public.funding_operations IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.async_tasks
  DROP CONSTRAINT IF EXISTS async_tasks_charge_id_fkey;

ALTER TABLE public.billing_charge_settlement_bases
  DROP CONSTRAINT IF EXISTS billing_charge_settlement_bases_charge_id_fkey;

ALTER TABLE public.billing_charge_settlement_bases
  ADD COLUMN IF NOT EXISTS created_at timestamp with time zone NOT NULL DEFAULT now();

UPDATE public.billing_charge_settlement_bases b
SET created_at = c.created_at
FROM public.billing_charges c
WHERE c.id = b.charge_id;

CREATE INDEX IF NOT EXISTS billing_charge_settlement_bases_created_idx
  ON public.billing_charge_settlement_bases (created_at);

UPDATE public.funding_operations f
SET payload = f.payload || jsonb_build_object(
  'billing_account_id', c.billing_account_id::text,
  'wallet_id', c.wallet_id::text,
  'charge_id', c.id::text
)
FROM public.billing_charges c
WHERE f.side = 'CUSTOMER'
  AND f.entity_id = c.id
  AND (
    NOT (f.payload ? 'billing_account_id')
    OR NOT (f.payload ? 'wallet_id')
    OR NOT (f.payload ? 'charge_id')
  );

CREATE INDEX IF NOT EXISTS billing_holds_conflict_idx
  ON public.billing_holds (request_id)
  WHERE state = 'CONFLICT';

CREATE INDEX IF NOT EXISTS async_tasks_refund_pending_idx
  ON public.async_tasks (charge_id)
  WHERE refund_eligibility IN ('PENDING', 'MANUAL_REVIEW') AND charge_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.billing_charges_archived_months (
  month date PRIMARY KEY,
  partition_name text NOT NULL,
  exported_at timestamp with time zone NOT NULL,
  charge_rows bigint NOT NULL CHECK (charge_rows >= 0),
  dropped_at timestamp with time zone NOT NULL DEFAULT now(),
  CONSTRAINT billing_charges_archived_months_month_check CHECK (
    month = date_trunc('month', month::timestamp)::date
  )
);

DROP VIEW public.inference_risk_audit;
DROP VIEW public.inference_risk_exposure;

ALTER TABLE public.billing_charges RENAME TO billing_charges_legacy;
ALTER TABLE public.billing_charges_legacy
  RENAME CONSTRAINT billing_charges_pkey TO billing_charges_legacy_pkey;
ALTER TABLE public.billing_charges_legacy
  RENAME CONSTRAINT billing_charges_request_id_key TO billing_charges_legacy_request_id_key;
ALTER INDEX public.billing_charges_billing_account_created_idx
  RENAME TO billing_charges_legacy_billing_account_created_idx;
ALTER INDEX public.billing_charges_wallet_debt_idx
  RENAME TO billing_charges_legacy_wallet_debt_idx;
ALTER INDEX public.billing_charges_supplier_journal_idx
  RENAME TO billing_charges_legacy_supplier_journal_idx;

CREATE TABLE public.billing_charges (
  id uuid NOT NULL,
  request_id uuid NOT NULL,
  billing_account_id uuid NOT NULL,
  wallet_id uuid NOT NULL,
  selected_attempt_id uuid,
  channel_id uuid,
  model text NOT NULL,
  operation text NOT NULL,
  currency text NOT NULL,
  billing_price_id uuid,
  cost_version_id uuid,
  usage jsonb DEFAULT '{}'::jsonb NOT NULL,
  usage_digest text NOT NULL,
  customer_atoms numeric(38,0) NOT NULL,
  funded_atoms numeric(38,0) NOT NULL,
  debt_atoms numeric(38,0) DEFAULT 0 NOT NULL,
  refunded_atoms numeric(38,0) DEFAULT 0 NOT NULL,
  debt_refunded_atoms numeric(38,0) DEFAULT 0 NOT NULL,
  supplier_cost_atoms numeric(38,0) DEFAULT 0 NOT NULL,
  supplier_currency text,
  lot_allocations jsonb DEFAULT '[]'::jsonb NOT NULL,
  plugin_audit jsonb DEFAULT '[]'::jsonb NOT NULL,
  charge_policy text DEFAULT 'CHARGE_CUSTOMER'::text NOT NULL,
  outcome text NOT NULL,
  customer_journal_id uuid,
  supplier_journal_id uuid,
  created_at timestamp with time zone DEFAULT now() NOT NULL,
  api_key_id uuid,
  pricing_override_id uuid,
  discount_numerator numeric(38,0),
  discount_denominator numeric(38,0),
  pricing_snapshot jsonb,
  observed_basis boolean DEFAULT false NOT NULL,
  primary_lot_id uuid,
  key_spend_counted boolean DEFAULT false NOT NULL,
  CONSTRAINT billing_charges_charge_policy_check CHECK (
    charge_policy = ANY (ARRAY['CHARGE_CUSTOMER'::text, 'PLATFORM_ABSORB'::text])
  ),
  CONSTRAINT billing_charges_check CHECK (
    refunded_atoms >= (0)::numeric AND refunded_atoms <= customer_atoms
  ),
  CONSTRAINT billing_charges_currency_check CHECK (
    char_length(currency) >= 3 AND char_length(currency) <= 8
    AND ltrim(currency, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = ''
  ),
  CONSTRAINT billing_charges_customer_atoms_check CHECK (customer_atoms >= (0)::numeric),
  CONSTRAINT billing_charges_debt_atoms_check CHECK (debt_atoms >= (0)::numeric),
  CONSTRAINT billing_charges_debt_refunded_atoms_check CHECK (debt_refunded_atoms >= (0)::numeric),
  CONSTRAINT billing_charges_funded_atoms_check CHECK (funded_atoms >= (0)::numeric),
  CONSTRAINT billing_charges_lot_allocations_check CHECK (
    jsonb_typeof(lot_allocations) = 'array'::text
  ),
  CONSTRAINT billing_charges_outcome_check CHECK (
    outcome = ANY (ARRAY[
      'SETTLED'::text,
      'RELEASED'::text,
      'DEBT'::text,
      'MODERATION_BLOCKED'::text,
      'UNKNOWN_RESOLVED'::text
    ])
  ),
  CONSTRAINT billing_charges_plugin_audit_check CHECK (jsonb_typeof(plugin_audit) = 'array'::text),
  CONSTRAINT billing_charges_supplier_cost_atoms_check CHECK (supplier_cost_atoms >= (0)::numeric),
  CONSTRAINT billing_charges_supplier_currency_check CHECK (
    supplier_currency IS NULL OR (
      char_length(supplier_currency) >= 3 AND char_length(supplier_currency) <= 8
      AND ltrim(supplier_currency, 'ABCDEFGHIJKLMNOPQRSTUVWXYZ') = ''
    )
  ),
  CONSTRAINT billing_charges_usage_check CHECK (jsonb_typeof(usage) = 'object'::text),
  CONSTRAINT billing_charges_usage_digest_check CHECK (
    char_length(usage_digest) = 64 AND ltrim(usage_digest, '0123456789abcdef') = ''
  ),
  CONSTRAINT billing_charges_pricing_snapshot_check CHECK (
    pricing_snapshot IS NULL OR jsonb_typeof(pricing_snapshot) = 'object'::text
  ),
  CONSTRAINT billing_charges_primary_lot_exclusive_chk CHECK (
    primary_lot_id IS NULL OR lot_allocations = '[]'::jsonb
  )
) PARTITION BY RANGE (created_at);

CREATE INDEX billing_charges_billing_account_created_idx
  ON public.billing_charges USING btree (billing_account_id, created_at DESC);

CREATE INDEX billing_charges_wallet_debt_idx
  ON public.billing_charges USING btree (wallet_id, created_at)
  WHERE (debt_atoms > (0)::numeric);

CREATE INDEX billing_charges_supplier_journal_idx
  ON public.billing_charges USING brin (supplier_journal_id)
  WITH (pages_per_range = 16, autosummarize = on)
  WHERE (supplier_journal_id IS NOT NULL);

CREATE TABLE public.billing_charges_default (
  LIKE public.billing_charges INCLUDING DEFAULTS INCLUDING CONSTRAINTS,
  CONSTRAINT billing_charges_default_pkey PRIMARY KEY (id)
);
CREATE UNIQUE INDEX billing_charges_default_request_id_key
  ON public.billing_charges_default USING btree (request_id);
ALTER TABLE public.billing_charges
  ATTACH PARTITION public.billing_charges_default DEFAULT;
REVOKE ALL ON TABLE public.billing_charges_default FROM PUBLIC;

DO $$
DECLARE
  v_month date;
  v_part text;
  v_first timestamptz;
  v_next timestamptz;
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
BEGIN
  FOR v_month IN
    SELECT DISTINCT m
    FROM (
      SELECT date_trunc('month', created_at AT TIME ZONE 'UTC')::date AS m
      FROM public.billing_charges_legacy
      UNION
      SELECT v_cur_month AS m
      UNION
      SELECT (v_cur_month + INTERVAL '1 month')::date AS m
    ) months
    ORDER BY m
  LOOP
    v_part := 'billing_charges_' || to_char(v_month, 'YYYYMM');
    v_first := v_month::timestamp AT TIME ZONE 'UTC';
    v_next := (v_month + INTERVAL '1 month')::timestamp AT TIME ZONE 'UTC';
    EXECUTE format(
      'CREATE TABLE public.%I (LIKE public.billing_charges INCLUDING DEFAULTS INCLUDING CONSTRAINTS, CONSTRAINT %I PRIMARY KEY (id))',
      v_part,
      v_part || '_pkey'
    );
    EXECUTE format(
      'CREATE UNIQUE INDEX %I ON public.%I USING btree (request_id)',
      v_part || '_request_id_key',
      v_part
    );
    EXECUTE format(
      'ALTER TABLE public.billing_charges ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
      v_part,
      v_first,
      v_next
    );
    EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', v_part);
  END LOOP;
END;
$$;

INSERT INTO public.billing_charges (
  id, request_id, billing_account_id, wallet_id, selected_attempt_id, channel_id,
  model, operation, currency, billing_price_id, cost_version_id, usage, usage_digest,
  customer_atoms, funded_atoms, debt_atoms, refunded_atoms, debt_refunded_atoms,
  supplier_cost_atoms, supplier_currency, lot_allocations, plugin_audit, charge_policy,
  outcome, customer_journal_id, supplier_journal_id, created_at, api_key_id,
  pricing_override_id, discount_numerator, discount_denominator, pricing_snapshot,
  observed_basis, primary_lot_id, key_spend_counted
)
SELECT
  id, request_id, billing_account_id, wallet_id, selected_attempt_id, channel_id,
  model, operation, currency, billing_price_id, cost_version_id, usage, usage_digest,
  customer_atoms, funded_atoms, debt_atoms, refunded_atoms, debt_refunded_atoms,
  supplier_cost_atoms, supplier_currency, lot_allocations, plugin_audit, charge_policy,
  outcome, customer_journal_id, supplier_journal_id, created_at, api_key_id,
  pricing_override_id, discount_numerator, discount_denominator, pricing_snapshot,
  observed_basis, primary_lot_id, key_spend_counted
FROM public.billing_charges_legacy;

DROP TABLE public.billing_charges_legacy;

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
  FROM public.billing_charges cb
  RIGHT JOIN public.ledger_entries e ON e.request_id IS NULL AND cb.supplier_journal_id = e.journal_id
  LEFT JOIN public.billing_holds h ON h.request_id = e.request_id
  LEFT JOIN public.billing_charges cs ON e.request_id IS NOT NULL AND h.request_id IS NULL AND cs.request_id = e.request_id
  WHERE e.side = 'SUPPLIER' AND e.kind = 'SUPPLIER_COST' AND e.account = 'upstream:expense'
  UNION ALL
  SELECT h.request_id, h.billing_account_id, f.entity_id, f.currency, f.created_at,
    -f.amount_atoms, 'OVERRUN_INCREASE'
  FROM public.funding_operations f
  JOIN public.billing_holds h ON h.request_id = split_part(f.external_ref, ':', 2)::uuid
  WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_ADJUST'
    AND f.external_ref LIKE 'supplier-overrun:%' AND f.amount_atoms < 0;

CREATE VIEW public.inference_risk_audit AS
SELECT p.scope, p.scope_id, p.currency,
  coalesce(sum(e.atoms) FILTER (WHERE e.booked_at IS NULL), 0) AS pending_atoms,
  coalesce(sum(e.atoms) FILTER (WHERE e.booked_at IS NOT NULL), 0) AS booked_atoms,
  count(e.basis) FILTER (WHERE e.atoms IS NULL OR e.atoms < 0) AS invalid_claims
FROM public.inference_risk_limits p
LEFT JOIN public.inference_risk_exposure e ON p.currency = e.currency
  AND (e.booked_at IS NULL OR e.booked_at >= p.cost_since)
  AND (p.scope = 'PLATFORM'
    OR (p.scope = 'BILLING_ACCOUNT' AND p.scope_id = e.billing_account_id::text)
    OR (p.scope = 'SUPPLIER' AND p.scope_id = e.supplier_id::text))
GROUP BY p.scope, p.scope_id, p.currency;

CREATE OR REPLACE FUNCTION public.serialize_inference_risk_policy() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Inference limits require read committed isolation';
  END IF;
  PERFORM pg_advisory_xact_lock_shared(88421009);
  LOCK TABLE public.billing_holds IN SHARE ROW EXCLUSIVE MODE;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.initialize_inference_risk() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
BEGIN
  PERFORM pg_advisory_xact_lock_shared(88421009);
  IF EXISTS (
    SELECT 1
    FROM public.billing_charges_archived_months m
    WHERE ((m.month + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC' > NEW.cost_since
  ) THEN
    RAISE EXCEPTION 'inference_risk_limits.cost_since cannot precede an archived and dropped billing_charges month'
      USING ERRCODE = 'P0409';
  END IF;
  PERFORM 1 FROM public.billing_charges LIMIT 1;
  INSERT INTO public.inference_risk_totals
    SELECT * FROM public.inference_risk_audit
    WHERE scope = NEW.scope AND scope_id = NEW.scope_id AND currency = NEW.currency
  ON CONFLICT (scope, scope_id, currency) DO UPDATE
    SET pending_atoms = excluded.pending_atoms, booked_atoms = excluded.booked_atoms,
        invalid_claims = excluded.invalid_claims;
  RETURN NULL;
END;
$$;

CREATE OR REPLACE FUNCTION public.book_inference_risk() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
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
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_billing_charges_uniqueness() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_min_month_date date;
  v_max_month_date date;
  v_count bigint;
  v_req_ids uuid[];
  v_ids uuid[];
  v_cur_month date;
  v_cur_start timestamptz;
  v_cur_month_num integer;
  v_prev_month_num integer;
  v_min_month timestamptz;
  v_next_month timestamptz;
  v_isolation text;
  v_dup_kind smallint := 0;
BEGIN
  SELECT
    date_trunc('month', min(created_at) AT TIME ZONE 'UTC')::date,
    date_trunc('month', max(created_at) AT TIME ZONE 'UTC')::date,
    count(*),
    array_agg(request_id),
    array_agg(id),
    date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date,
    current_setting('transaction_isolation')
  INTO
    v_min_month_date,
    v_max_month_date,
    v_count,
    v_req_ids,
    v_ids,
    v_cur_month,
    v_isolation
  FROM new_charges;

  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NOT EXISTS (
      SELECT id, request_id, created_at FROM new_charges
      EXCEPT ALL
      SELECT id, request_id, created_at FROM old_charges
    ) THEN
      RETURN NULL;
    END IF;
  END IF;

  IF v_isolation <> 'read committed' THEN
    RAISE EXCEPTION 'billing_charges mutations require read committed isolation'
      USING ERRCODE = '25001';
  END IF;

  v_min_month := v_min_month_date::timestamp AT TIME ZONE 'UTC';
  v_next_month := ((v_min_month_date + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';

  IF TG_OP = 'INSERT' AND v_min_month_date = v_max_month_date AND v_min_month_date = v_cur_month THEN
    v_cur_start := v_cur_month::timestamp AT TIME ZONE 'UTC';
    v_cur_month_num := (EXTRACT(YEAR FROM v_cur_month)::integer * 100) + EXTRACT(MONTH FROM v_cur_month)::integer;
    PERFORM pg_advisory_xact_lock_shared(88421008, 0);
    PERFORM pg_advisory_xact_lock_shared(88421008, v_cur_month_num);
    IF date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date <> v_cur_month THEN
      RAISE EXCEPTION 'billing_charges crossed UTC month boundary during uniqueness check'
        USING ERRCODE = '40001';
    END IF;
    IF clock_timestamp() < v_cur_start + INTERVAL '15 minutes' THEN
      v_prev_month_num := (EXTRACT(YEAR FROM (v_cur_month - INTERVAL '1 month')::date)::integer * 100)
        + EXTRACT(MONTH FROM (v_cur_month - INTERVAL '1 month')::date)::integer;
      IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_locks l
        WHERE l.locktype = 'advisory'
          AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = current_database())
          AND l.classid = 88421008
          AND l.objid = v_prev_month_num
          AND l.objsubid = 2
          AND l.mode = 'ShareLock'
          AND l.pid <> pg_backend_pid()
      ) THEN
        PERFORM pg_advisory_xact_lock(88421008, v_prev_month_num);
      END IF;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(88421008, 0);
  END IF;

  IF TG_OP = 'INSERT' AND v_min_month_date = v_max_month_date THEN
    SELECT
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM public.billing_charges c
          WHERE c.created_at < v_min_month AND c.request_id = ANY(v_req_ids)
        ) OR EXISTS (
          SELECT 1
          FROM public.billing_charges c
          WHERE c.created_at >= v_next_month AND c.request_id = ANY(v_req_ids)
        ) THEN 1
        WHEN EXISTS (
          SELECT 1
          FROM public.billing_charges c
          WHERE c.created_at < v_min_month AND c.id = ANY(v_ids)
        ) OR EXISTS (
          SELECT 1
          FROM public.billing_charges c
          WHERE c.created_at >= v_next_month AND c.id = ANY(v_ids)
        ) THEN 2
        ELSE 0
      END
    INTO v_dup_kind;
  ELSE
    SELECT
      CASE
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY request_id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.billing_charges c ON c.request_id = n.request_id
          WHERE c.created_at <> n.created_at OR c.id <> n.id
        ) THEN 1
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.billing_charges c ON c.id = n.id
          WHERE c.created_at <> n.created_at OR c.request_id <> n.request_id
        ) THEN 2
        ELSE 0
      END
    INTO v_dup_kind;
  END IF;

  IF v_dup_kind = 1 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "billing_charges_request_id_key"'
      USING ERRCODE = '23505', CONSTRAINT = 'billing_charges_request_id_key';
  END IF;

  IF v_dup_kind = 2 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "billing_charges_pkey"'
      USING ERRCODE = '23505', CONSTRAINT = 'billing_charges_pkey';
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER billing_charges_global_uniqueness_ins
  AFTER INSERT ON public.billing_charges
  REFERENCING NEW TABLE AS new_charges
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_billing_charges_uniqueness();

CREATE TRIGGER billing_charges_global_uniqueness_upd
  AFTER UPDATE ON public.billing_charges
  REFERENCING OLD TABLE AS old_charges NEW TABLE AS new_charges
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_billing_charges_uniqueness();

CREATE OR REPLACE FUNCTION public.prepare_ledger_month(p_month date) RETURNS void
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $_$
DECLARE
  wanted_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  charge_part text;
  entry_part text;
  first_day timestamptz;
  next_day timestamptz;
  need_charges boolean;
  need_entries boolean;
  has_default_rows boolean;
BEGIN
  IF p_month IS NULL OR (p_month <> wanted_month AND p_month <> (wanted_month + INTERVAL '1 month')::date) THEN
    RAISE EXCEPTION 'only the current and next UTC month may be prepared' USING ERRCODE = 'P0422';
  END IF;

  charge_part := 'billing_charges_' || to_char(p_month, 'YYYYMM');
  entry_part := 'ledger_entries_' || to_char(p_month, 'YYYYMM');
  first_day := p_month::timestamp AT TIME ZONE 'UTC';
  next_day := (p_month + INTERVAL '1 month')::timestamp AT TIME ZONE 'UTC';

  need_charges := NOT EXISTS (
    SELECT 1 FROM pg_inherits
    WHERE inhrelid = to_regclass('public.' || charge_part)
      AND inhparent = 'public.billing_charges'::regclass
  );
  need_entries := NOT EXISTS (
    SELECT 1 FROM pg_inherits
    WHERE inhrelid = to_regclass('public.' || entry_part)
      AND inhparent = 'public.ledger_entries'::regclass
  );
  IF NOT need_charges AND NOT need_entries THEN
    RETURN;
  END IF;

  PERFORM pg_advisory_xact_lock(88421009);

  IF NOT EXISTS (
    SELECT 1 FROM pg_inherits
    WHERE inhrelid = to_regclass('public.' || charge_part)
      AND inhparent = 'public.billing_charges'::regclass
  ) THEN
    IF p_month = wanted_month THEN
      LOCK TABLE public.billing_charges IN ACCESS EXCLUSIVE MODE;
    ELSE
      LOCK TABLE public.billing_charges IN SHARE UPDATE EXCLUSIVE MODE;
      LOCK TABLE public.billing_charges_default IN ACCESS EXCLUSIVE MODE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_inherits
      WHERE inhrelid = to_regclass('public.' || charge_part)
        AND inhparent = 'public.billing_charges'::regclass
    ) THEN
      SELECT EXISTS (
        SELECT 1 FROM public.billing_charges_default
        WHERE created_at >= first_day AND created_at < next_day
      ) INTO has_default_rows;

      EXECUTE format(
        'CREATE TABLE public.%I (LIKE public.billing_charges INCLUDING DEFAULTS INCLUDING CONSTRAINTS, CONSTRAINT %I PRIMARY KEY (id))',
        charge_part,
        charge_part || '_pkey'
      );
      EXECUTE format(
        'CREATE UNIQUE INDEX %I ON public.%I USING btree (request_id)',
        charge_part || '_request_id_key',
        charge_part
      );
      IF has_default_rows THEN
        EXECUTE format(
          'WITH moved AS (
             DELETE FROM public.billing_charges_default
             WHERE created_at >= $1 AND created_at < $2
             RETURNING *
           ) INSERT INTO public.%I SELECT * FROM moved',
          charge_part
        ) USING first_day, next_day;
      END IF;
      EXECUTE format(
        'ALTER TABLE public.billing_charges ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
        charge_part,
        first_day,
        next_day
      );
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', charge_part);
    END IF;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_inherits
    WHERE inhrelid = to_regclass('public.' || entry_part)
      AND inhparent = 'public.ledger_entries'::regclass
  ) THEN
    IF p_month = wanted_month THEN
      LOCK TABLE public.ledger_entries IN ACCESS EXCLUSIVE MODE;
    ELSE
      LOCK TABLE public.ledger_entries IN SHARE UPDATE EXCLUSIVE MODE;
      LOCK TABLE public.ledger_entries_default IN ACCESS EXCLUSIVE MODE;
    END IF;

    IF NOT EXISTS (
      SELECT 1 FROM pg_inherits
      WHERE inhrelid = to_regclass('public.' || entry_part)
        AND inhparent = 'public.ledger_entries'::regclass
    ) THEN
      SELECT EXISTS (
        SELECT 1 FROM public.ledger_entries_default
        WHERE created_at >= first_day AND created_at < next_day
      ) INTO has_default_rows;

      EXECUTE format(
        'CREATE TABLE public.%I (LIKE public.ledger_entries INCLUDING DEFAULTS INCLUDING CONSTRAINTS)',
        entry_part
      );
      IF has_default_rows THEN
        ALTER TABLE public.ledger_entries_default DISABLE TRIGGER immutable_ledger_entries;
        EXECUTE format(
          'WITH moved AS (
             DELETE FROM public.ledger_entries_default
             WHERE created_at >= $1 AND created_at < $2
             RETURNING *
           ) INSERT INTO public.%I SELECT * FROM moved',
          entry_part
        ) USING first_day, next_day;
        ALTER TABLE public.ledger_entries_default ENABLE TRIGGER immutable_ledger_entries;
      END IF;
      EXECUTE format(
        'ALTER TABLE public.ledger_entries ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
        entry_part,
        first_day,
        next_day
      );
      EXECUTE format('REVOKE ALL ON TABLE public.%I FROM PUBLIC', entry_part);
    END IF;
  END IF;
END;
$_$;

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
          OR (
            NOT EXISTS (
              SELECT 1
              FROM public.billing_charges c
              WHERE c.request_id = h.request_id
            )
            AND EXISTS (
              SELECT 1
              FROM public.billing_charges_archived_months m
              WHERE h.closed_at >= m.month::timestamp AT TIME ZONE 'UTC'
                AND h.closed_at < ((m.month + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC'
            )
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

CREATE OR REPLACE FUNCTION public.drop_archived_billing_charges_month(
  p_month date,
  p_expected_database text DEFAULT NULL,
  p_exported_at timestamp with time zone DEFAULT NULL,
  p_expected_rows bigint DEFAULT NULL,
  p_expected_customer_atoms numeric DEFAULT NULL,
  p_expected_funded_atoms numeric DEFAULT NULL,
  p_expected_debt_atoms numeric DEFAULT NULL,
  p_expected_refunded_atoms numeric DEFAULT NULL,
  p_expected_debt_refunded_atoms numeric DEFAULT NULL,
  p_expected_supplier_cost_atoms numeric DEFAULT NULL
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_part text;
  v_part_oid regclass;
  v_first timestamptz;
  v_next timestamptz;
  v_grace_cutoff timestamptz;
  v_blocked boolean := false;
  v_deleted_bases bigint := 0;
  v_actual_rows bigint := 0;
  v_actual_customer numeric := 0;
  v_actual_funded numeric := 0;
  v_actual_debt numeric := 0;
  v_actual_refunded numeric := 0;
  v_actual_debt_refunded numeric := 0;
  v_actual_supplier_cost numeric := 0;
BEGIN
  IF p_month IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date THEN
    RAISE EXCEPTION 'Archive drop requires the first day of a UTC month' USING ERRCODE = 'P0422';
  END IF;

  IF p_month >= v_cur_month THEN
    RAISE EXCEPTION 'Only strictly past UTC months may be dropped from billing_charges'
      USING ERRCODE = 'P0422';
  END IF;

  v_part := 'billing_charges_' || to_char(p_month, 'YYYYMM');
  v_first := p_month::timestamp AT TIME ZONE 'UTC';
  v_next := (p_month + INTERVAL '1 month')::timestamp AT TIME ZONE 'UTC';
  v_grace_cutoff := v_next + INTERVAL '60 seconds';

  IF clock_timestamp() < v_grace_cutoff THEN
    RAISE EXCEPTION 'UTC month % is still within the 60-second post-close settlement grace window', to_char(p_month, 'YYYY-MM')
      USING ERRCODE = 'P0422';
  END IF;

  IF p_exported_at IS NOT NULL AND p_exported_at < v_grace_cutoff THEN
    RAISE EXCEPTION 'Archive manifest was exported before the UTC month closed cleanly'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_expected_database IS NOT NULL AND p_expected_database <> current_database() THEN
    RAISE EXCEPTION 'Archive manifest database % does not match current database %', p_expected_database, current_database()
      USING ERRCODE = 'P0409';
  END IF;

  PERFORM pg_advisory_xact_lock(88421009);
  LOCK TABLE public.billing_charges IN ACCESS EXCLUSIVE MODE;

  v_part_oid := to_regclass('public.' || v_part);
  IF v_part_oid IS NULL OR NOT EXISTS (
    SELECT 1 FROM pg_inherits
    WHERE inhrelid = v_part_oid
      AND inhparent = 'public.billing_charges'::regclass
  ) THEN
    IF EXISTS (
      SELECT 1 FROM public.billing_charges_default
      WHERE created_at >= v_first AND created_at < v_next
    ) THEN
      RETURN jsonb_build_object(
        'dropped', false,
        'partition', v_part,
        'month', to_char(p_month, 'YYYY-MM'),
        'reason', 'rows_in_default_partition'
      );
    END IF;
    RETURN jsonb_build_object(
      'dropped', false,
      'partition', v_part,
      'month', to_char(p_month, 'YYYY-MM'),
      'reason', 'partition_not_attached'
    );
  END IF;

  EXECUTE format(
    'SELECT EXISTS (SELECT 1 FROM public.%I WHERE debt_atoms > 0)',
    v_part
  ) INTO v_blocked;
  IF v_blocked THEN
    RAISE EXCEPTION 'Cannot drop % while unpaid debt charges remain', v_part
      USING ERRCODE = 'P0409';
  END IF;

  IF EXISTS (SELECT 1 FROM public.inference_risk_limits WHERE cost_since < v_next) THEN
    EXECUTE format(
      'SELECT EXISTS (SELECT 1 FROM public.%I WHERE supplier_journal_id IS NOT NULL)',
      v_part
    ) INTO v_blocked;
    IF v_blocked THEN
      RAISE EXCEPTION 'Cannot drop % while active inference risk limits cover its period', v_part
        USING ERRCODE = 'P0409';
    END IF;
  END IF;

  EXECUTE format(
    'SELECT EXISTS (
       SELECT 1
       FROM public.api_keys k
       WHERE k.spend_limit_atoms IS NULL
         AND k.spend_limit_window = ''LIFETIME''
         AND k.spend_window_start < $1
         AND EXISTS (
           SELECT 1
           FROM public.%I c
           WHERE c.billing_account_id = k.billing_account_id
             AND c.api_key_id = k.id
             AND NOT c.key_spend_counted
             AND c.created_at >= k.spend_window_start
         )
     )',
    v_part
  ) INTO v_blocked USING v_next;
  IF v_blocked THEN
    RAISE EXCEPTION 'Cannot drop % while unlimited LIFETIME API keys still rely on its charges', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'SELECT (
       EXISTS (
         SELECT 1 FROM public.billing_holds h JOIN public.%I c ON c.request_id = h.request_id
         WHERE h.state IN (''HELD'', ''UNKNOWN'')
       )
       OR EXISTS (
         SELECT 1 FROM public.billing_holds h JOIN public.%I c ON c.request_id = h.request_id
         WHERE h.state = ''CONFLICT''
       )
       OR EXISTS (
         SELECT 1 FROM public.billing_holds h JOIN public.%I c ON c.request_id = h.request_id
         WHERE h.delivery_review IS NOT NULL AND NOT (h.delivery_review ? ''decision'')
       )
       OR EXISTS (
         SELECT 1 FROM public.billing_holds h JOIN public.%I c ON c.request_id = h.request_id
         WHERE h.delivery_confirmation_due_at IS NOT NULL
       )
       OR EXISTS (
         SELECT 1 FROM public.billing_holds h JOIN public.%I c ON c.request_id = h.request_id
         WHERE h.state IN (''SETTLED'', ''RELEASED'') AND h.supplier_holds @> ''[{"state":"UNKNOWN"}]''::jsonb
       )
     )',
    v_part, v_part, v_part, v_part, v_part
  ) INTO v_blocked;
  IF v_blocked THEN
    RAISE EXCEPTION 'Cannot drop % while unresolved holds, pending delivery confirmations, or open delivery reviews reference its charges', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'SELECT (
       EXISTS (
         SELECT 1 FROM public.billing_reconciliation_receipts r JOIN public.%I c ON c.request_id = r.request_id
         WHERE r.state IN (''PENDING'', ''REVIEW'')
       )
       OR EXISTS (
         SELECT 1 FROM public.billing_reconciliation_polls p JOIN public.%I c ON c.request_id = p.request_id
       )
     )',
    v_part, v_part
  ) INTO v_blocked;
  IF v_blocked THEN
    RAISE EXCEPTION 'Cannot drop % while pending reconciliation receipts or polls reference its charges', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'SELECT (
       EXISTS (
         SELECT 1 FROM public.async_tasks t JOIN public.%I c ON c.id = t.charge_id
         WHERE t.status IN (''QUEUED'', ''PROCESSING'') AND t.charge_id IS NOT NULL
       )
       OR EXISTS (
         SELECT 1 FROM public.async_tasks t JOIN public.%I c ON c.id = t.charge_id
         WHERE t.refund_eligibility IN (''PENDING'', ''MANUAL_REVIEW'') AND t.charge_id IS NOT NULL
       )
     )',
    v_part, v_part
  ) INTO v_blocked;
  IF v_blocked THEN
    RAISE EXCEPTION 'Cannot drop % while active or refund-pending async tasks reference its charges', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'SELECT
       count(*)::bigint,
       coalesce(sum(customer_atoms), 0),
       coalesce(sum(funded_atoms), 0),
       coalesce(sum(debt_atoms), 0),
       coalesce(sum(refunded_atoms), 0),
       coalesce(sum(debt_refunded_atoms), 0),
       coalesce(sum(supplier_cost_atoms), 0)
     FROM public.%I',
    v_part
  ) INTO
    v_actual_rows,
    v_actual_customer,
    v_actual_funded,
    v_actual_debt,
    v_actual_refunded,
    v_actual_debt_refunded,
    v_actual_supplier_cost;

  IF (p_expected_rows IS NOT NULL AND v_actual_rows <> p_expected_rows)
    OR (p_expected_customer_atoms IS NOT NULL AND v_actual_customer <> p_expected_customer_atoms)
    OR (p_expected_funded_atoms IS NOT NULL AND v_actual_funded <> p_expected_funded_atoms)
    OR (p_expected_debt_atoms IS NOT NULL AND v_actual_debt <> p_expected_debt_atoms)
    OR (p_expected_refunded_atoms IS NOT NULL AND v_actual_refunded <> p_expected_refunded_atoms)
    OR (p_expected_debt_refunded_atoms IS NOT NULL AND v_actual_debt_refunded <> p_expected_debt_refunded_atoms)
    OR (p_expected_supplier_cost_atoms IS NOT NULL AND v_actual_supplier_cost <> p_expected_supplier_cost_atoms)
  THEN
    RAISE EXCEPTION 'Archive manifest does not match live partition % (re-export after latest mutations)', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'DELETE FROM public.billing_charge_settlement_bases b
     USING public.%I c
     WHERE b.charge_id = c.id',
    v_part
  );
  GET DIAGNOSTICS v_deleted_bases = ROW_COUNT;

  EXECUTE format('ALTER TABLE public.billing_charges DETACH PARTITION public.%I', v_part);
  EXECUTE format('DROP TABLE public.%I', v_part);

  INSERT INTO public.billing_charges_archived_months (
    month, partition_name, exported_at, charge_rows
  ) VALUES (
    p_month, v_part, COALESCE(p_exported_at, clock_timestamp()), v_actual_rows
  )
  ON CONFLICT (month) DO UPDATE SET
    partition_name = excluded.partition_name,
    exported_at = excluded.exported_at,
    charge_rows = excluded.charge_rows,
    dropped_at = now();

  RETURN jsonb_build_object(
    'dropped', true,
    'partition', v_part,
    'month', to_char(p_month, 'YYYY-MM'),
    'charge_rows', v_actual_rows,
    'deleted_settlement_bases', v_deleted_bases
  );
END;
$$;

REVOKE ALL ON TABLE public.billing_charges FROM PUBLIC;
REVOKE ALL ON TABLE public.billing_charges_archived_months FROM PUBLIC;
REVOKE ALL ON TABLE public.inference_risk_exposure FROM PUBLIC;
REVOKE ALL ON TABLE public.inference_risk_audit FROM PUBLIC;
REVOKE ALL ON FUNCTION public.book_inference_risk() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.serialize_inference_risk_policy() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.initialize_inference_risk() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.enforce_billing_charges_uniqueness() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prepare_ledger_month(date) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.prune_ledger_hot_tables(timestamptz, timestamptz, timestamptz, integer) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.drop_archived_billing_charges_month(
  date, text, timestamptz, bigint, numeric, numeric, numeric, numeric, numeric, numeric
) FROM PUBLIC;

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_data') THEN
    GRANT SELECT, INSERT ON public.billing_charges TO stg_data;
    GRANT SELECT ON public.billing_charges_archived_months TO stg_data;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_control') THEN
    GRANT SELECT, INSERT, UPDATE ON public.billing_charges TO stg_control;
    GRANT SELECT ON public.billing_charges_archived_months TO stg_control;
    GRANT EXECUTE ON FUNCTION public.drop_archived_billing_charges_month(
      date, text, timestamptz, bigint, numeric, numeric, numeric, numeric, numeric, numeric
    ) TO stg_control;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_worker') THEN
    GRANT SELECT, INSERT ON public.billing_charges TO stg_worker;
    GRANT UPDATE (funded_atoms, debt_atoms, lot_allocations, primary_lot_id, outcome)
      ON public.billing_charges TO stg_worker;
    GRANT SELECT ON public.billing_charges_archived_months TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.prepare_ledger_month(date) TO stg_worker;
    GRANT EXECUTE ON FUNCTION public.prune_ledger_hot_tables(timestamptz, timestamptz, timestamptz, integer) TO stg_worker;
  END IF;
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_audit') THEN
    GRANT SELECT ON public.billing_charges, public.billing_charges_archived_months,
      public.inference_risk_exposure, public.inference_risk_audit
      TO stg_audit;
  END IF;
END;
$$;
