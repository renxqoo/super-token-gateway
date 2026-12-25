ALTER TABLE public.wallet_transactions
  DROP CONSTRAINT IF EXISTS wallet_transactions_idempotency_key_key;

CREATE UNIQUE INDEX IF NOT EXISTS wallet_transactions_idempotency_non_usage_uq
  ON public.wallet_transactions (idempotency_key)
  WHERE kind <> 'USAGE_BATCH';

DROP INDEX IF EXISTS public.wallet_transactions_currency_kind_idx;

CREATE INDEX IF NOT EXISTS wallet_transactions_currency_kind_non_usage_idx
  ON public.wallet_transactions (currency, kind)
  WHERE kind <> 'USAGE_BATCH';

CREATE UNIQUE INDEX IF NOT EXISTS wallet_transactions_usage_bucket_uq
  ON public.wallet_transactions (organization_id, idempotency_key)
  WHERE kind = 'USAGE_BATCH';

ALTER TABLE public.wallets SET (fillfactor = 70);
ALTER TABLE public.api_key_spend_buckets SET (fillfactor = 70);
ALTER TABLE public.usage_daily_rollups SET (fillfactor = 70);
ALTER TABLE public.wallet_transactions SET (fillfactor = 70);

CREATE TABLE public.pricing_snapshots (
  id INTEGER GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  digest BYTEA NOT NULL UNIQUE,
  snapshot JSONB NOT NULL,
  CONSTRAINT pricing_snapshots_snapshot_check CHECK (jsonb_typeof(snapshot) = 'object')
);

ALTER TABLE public.usage_charges
  ADD COLUMN IF NOT EXISTS pricing_snapshot_id INTEGER REFERENCES public.pricing_snapshots(id);

CREATE OR REPLACE FUNCTION public.enforce_usage_charges_uniqueness() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_min_created_at timestamptz;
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
  v_archived_end timestamptz;
  v_isolation text;
  v_part_name text;
  v_has_prev boolean := false;
  v_has_next boolean := false;
  v_dup_kind smallint := 0;
BEGIN
  SELECT
    min(n.created_at),
    date_trunc('month', min(n.created_at) AT TIME ZONE 'UTC')::date,
    date_trunc('month', max(n.created_at) AT TIME ZONE 'UTC')::date,
    count(*),
    array_agg(n.request_id),
    array_agg(n.id),
    date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date,
    current_setting('transaction_isolation'),
    (SELECT max(m.month_end) FROM public.usage_charges_archived_months m)
  INTO
    v_min_created_at,
    v_min_month_date,
    v_max_month_date,
    v_count,
    v_req_ids,
    v_ids,
    v_cur_month,
    v_isolation,
    v_archived_end
  FROM new_charges n;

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
    RAISE EXCEPTION 'usage_charges mutations require read committed isolation'
      USING ERRCODE = '25001';
  END IF;

  IF v_archived_end IS NOT NULL AND v_min_created_at < v_archived_end THEN
    RAISE EXCEPTION 'Cannot write usage_charges before archived month boundary %', v_archived_end
      USING ERRCODE = 'P0409';
  END IF;

  v_min_month := v_min_month_date::timestamp AT TIME ZONE 'UTC';
  v_next_month := ((v_min_month_date + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';

  IF TG_OP = 'INSERT' AND v_min_month_date = v_max_month_date AND v_min_month_date = v_cur_month THEN
    v_cur_start := v_cur_month::timestamp AT TIME ZONE 'UTC';
    v_cur_month_num := (EXTRACT(YEAR FROM v_cur_month)::integer * 100) + EXTRACT(MONTH FROM v_cur_month)::integer;
    PERFORM pg_advisory_xact_lock_shared(88421008, 0);
    PERFORM pg_advisory_xact_lock_shared(88421008, v_cur_month_num);
    IF date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date <> v_cur_month THEN
      RAISE EXCEPTION 'usage_charges crossed UTC month boundary during uniqueness check'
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
    v_part_name := 'usage_charges_' || to_char(v_min_month_date, 'YYYYMM');
    SELECT
      coalesce(bool_or(c.relname !~ '^usage_charges_[0-9]{6}$' OR c.relname < v_part_name), false),
      coalesce(bool_or(c.relname !~ '^usage_charges_[0-9]{6}$' OR c.relname > v_part_name), false)
    INTO v_has_prev, v_has_next
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    WHERE i.inhparent = 'public.usage_charges'::regclass;

    IF v_has_prev AND v_has_next THEN
      SELECT
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE (c.created_at < v_min_month OR c.created_at >= v_next_month)
              AND c.request_id = ANY(v_req_ids)
          ) THEN 1
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE (c.created_at < v_min_month OR c.created_at >= v_next_month)
              AND c.id = ANY(v_ids)
          ) THEN 2
          ELSE 0
        END
      INTO v_dup_kind;
    ELSIF v_has_prev THEN
      SELECT
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE c.created_at < v_min_month AND c.request_id = ANY(v_req_ids)
          ) THEN 1
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE c.created_at < v_min_month AND c.id = ANY(v_ids)
          ) THEN 2
          ELSE 0
        END
      INTO v_dup_kind;
    ELSIF v_has_next THEN
      SELECT
        CASE
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE c.created_at >= v_next_month AND c.request_id = ANY(v_req_ids)
          ) THEN 1
          WHEN EXISTS (
            SELECT 1
            FROM public.usage_charges c
            WHERE c.created_at >= v_next_month AND c.id = ANY(v_ids)
          ) THEN 2
          ELSE 0
        END
      INTO v_dup_kind;
    END IF;
  ELSE
    SELECT
      CASE
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY request_id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.usage_charges c ON c.request_id = n.request_id
          WHERE c.created_at <> n.created_at OR c.id <> n.id
        ) THEN 1
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.usage_charges c ON c.id = n.id
          WHERE c.created_at <> n.created_at OR c.request_id <> n.request_id
        ) THEN 2
        ELSE 0
      END
    INTO v_dup_kind;
  END IF;

  IF v_dup_kind = 1 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "usage_charges_request_id_key"'
      USING ERRCODE = '23505', CONSTRAINT = 'usage_charges_request_id_key';
  END IF;

  IF v_dup_kind = 2 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "usage_charges_pkey"'
      USING ERRCODE = '23505', CONSTRAINT = 'usage_charges_pkey';
  END IF;

  RETURN NULL;
END;
$$;
