SET LOCAL statement_timeout = '15min';

LOCK TABLE public.inference_risk_limits, public.billing_holds, ONLY public.ledger_entries,
  public.funding_operations IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.inference_risk_totals (
  scope text NOT NULL,
  scope_id text NOT NULL,
  currency text NOT NULL,
  pending_atoms numeric NOT NULL CHECK (pending_atoms >= 0),
  booked_atoms numeric NOT NULL CHECK (booked_atoms >= 0),
  invalid_claims bigint NOT NULL CHECK (invalid_claims >= 0),
  PRIMARY KEY (scope, scope_id, currency),
  FOREIGN KEY (scope, scope_id, currency)
    REFERENCES public.inference_risk_limits (scope, scope_id, currency) ON UPDATE CASCADE ON DELETE CASCADE
) WITH (fillfactor=70);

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

INSERT INTO public.inference_risk_totals SELECT * FROM public.inference_risk_audit;

CREATE OR REPLACE FUNCTION public.serialize_inference_risk_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Inference limits require read committed isolation';
  END IF;
  LOCK TABLE public.billing_holds IN SHARE ROW EXCLUSIVE MODE;
  RETURN NULL;
END
$$;

CREATE FUNCTION public.initialize_inference_risk() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  INSERT INTO public.inference_risk_totals
    SELECT * FROM public.inference_risk_audit
    WHERE scope = NEW.scope AND scope_id = NEW.scope_id AND currency = NEW.currency
  ON CONFLICT (scope, scope_id, currency) DO UPDATE
    SET pending_atoms = excluded.pending_atoms, booked_atoms = excluded.booked_atoms,
        invalid_claims = excluded.invalid_claims;
  RETURN NULL;
END
$$;

CREATE TRIGGER initialize_inference_risk AFTER INSERT OR UPDATE OF scope, scope_id, currency, cost_since
  ON public.inference_risk_limits FOR EACH ROW EXECUTE FUNCTION public.initialize_inference_risk();

CREATE FUNCTION public.inference_risk_subjects(customer uuid, supplier uuid)
RETURNS TABLE(scope text, scope_id text)
LANGUAGE sql IMMUTABLE PARALLEL SAFE ROWS 3 AS $$
  VALUES ('PLATFORM', '*'), ('BILLING_ACCOUNT', customer::text), ('SUPPLIER', supplier::text)
$$;

CREATE FUNCTION public.book_inference_risk() RETURNS trigger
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
    SELECT array_agg(ROW(coalesce(e.request_id, c.request_id), coalesce(h.billing_account_id, c.billing_account_id),
      e.entity_id, e.currency, e.created_at, coalesce(c.supplier_cost_atoms, e.atoms), e.kind)::public.inference_risk_exposure)
    INTO charges
    FROM risk_entries e
    LEFT JOIN public.billing_holds h ON h.request_id = e.request_id
    LEFT JOIN public.billing_charges c ON e.request_id IS NULL AND c.supplier_journal_id = e.journal_id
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

CREATE TRIGGER book_inference_cost AFTER INSERT ON public.ledger_entries
  REFERENCING NEW TABLE AS risk_entries FOR EACH STATEMENT EXECUTE FUNCTION public.book_inference_risk();
CREATE TRIGGER book_inference_adjustment AFTER INSERT ON public.funding_operations
  REFERENCING NEW TABLE AS risk_adjustments FOR EACH STATEMENT EXECUTE FUNCTION public.book_inference_risk();

CREATE TYPE public.inference_risk_hold AS (
  request_id uuid, billing_account_id uuid, state text, supplier_holds jsonb
);

CREATE FUNCTION public.prior_inference_cost(request uuid, asset text, supplier text) RETURNS numeric
LANGUAGE plpgsql STABLE SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RETURN (SELECT coalesce(sum(atoms), 0) FROM public.inference_risk_exposure
    WHERE request_id = request AND currency = asset AND booked_at IS NOT NULL
      AND (supplier IS NULL OR supplier_id::text = supplier));
END
$$;

CREATE OR REPLACE FUNCTION public.check_inference_risk() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  prior public.inference_risk_hold[];
  following public.inference_risk_hold[];
  policy record;
  item record;
  totals public.inference_risk_totals%ROWTYPE;
  exposure numeric;
BEGIN
  IF current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'Inference limits require read committed isolation';
  END IF;
  IF NOT EXISTS (SELECT FROM public.inference_risk_limits) THEN RETURN NULL; END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT array_agg(ROW(request_id, billing_account_id, state, supplier_holds)::public.inference_risk_hold)
      INTO prior FROM prior_holds;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT array_agg(ROW(request_id, billing_account_id, state, supplier_holds)::public.inference_risk_hold)
      INTO following FROM next_holds;
  END IF;
  IF prior IS NOT DISTINCT FROM following THEN RETURN NULL; END IF;

  FOR policy IN
    WITH claims AS MATERIALIZED (
      SELECT h.request_id, h.billing_account_id, h.sign, a,
        h.sign = 1 AND h.supplier_holds @> '[{"state":"SETTLED"}]' AS has_cost
      FROM (
        SELECT p.*, -1 AS sign FROM unnest(prior) p
        UNION ALL
        SELECT n.*, 1 AS sign FROM unnest(following) n
      ) h CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) a
      WHERE a->>'state' = 'UNKNOWN'
        OR (a->>'state' = 'HELD' AND h.state IN ('HELD','UNKNOWN','CONFLICT'))
    ), entries AS MATERIALIZED (
      SELECT c.request_id, c.billing_account_id AS customer, (a->>'account_id')::uuid AS supplier,
        a->>'currency' AS currency, sign, has_cost,
        CASE WHEN jsonb_typeof(a->'held_atoms') = 'string' AND a->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
          THEN (a->>'held_atoms')::numeric END AS atoms,
        sign = 1 AND a->>'state' = 'HELD' AND NOT EXISTS (
          SELECT FROM claims b WHERE b.sign = -1 AND b.request_id = c.request_id
            AND b.billing_account_id = c.billing_account_id AND b.a->>'state' = 'HELD'
            AND b.a->>'attempt_id' = c.a->>'attempt_id' AND b.a->>'account_id' = c.a->>'account_id'
            AND b.a->>'currency' = c.a->>'currency' AND b.a->>'held_atoms' = c.a->>'held_atoms'
        ) AS admission
      FROM claims c
    ), requests AS (
      SELECT s.scope, s.scope_id, e.currency, e.request_id,
        coalesce(sum(sign * atoms), 0) AS pending,
        coalesce(sum(sign) FILTER (WHERE atoms IS NULL), 0) AS invalid,
        bool_or(admission) AS admission,
        coalesce(sum(atoms) FILTER (WHERE sign = 1), 0) +
          CASE WHEN bool_or(admission) AND bool_or(has_cost) THEN
            public.prior_inference_cost(e.request_id, e.currency, CASE WHEN s.scope = 'SUPPLIER' THEN s.scope_id END)
          ELSE 0 END AS requested
      FROM entries e CROSS JOIN LATERAL public.inference_risk_subjects(customer, supplier) s
      GROUP BY s.scope, s.scope_id, e.currency, e.request_id
    ), changes AS (
      SELECT scope, scope_id, currency, sum(pending) AS pending, sum(invalid) AS invalid,
        bool_or(admission) AS admission,
        array_agg(request_id ORDER BY requested DESC, request_id) FILTER (WHERE admission) AS request_ids,
        array_agg(requested ORDER BY requested DESC, request_id) FILTER (WHERE admission) AS costs
      FROM requests GROUP BY scope, scope_id, currency
    )
    SELECT p.*, d.pending, d.invalid, d.admission, d.request_ids, d.costs, d.currency AS requested_currency
    FROM changes d JOIN public.inference_risk_limits p USING (scope, scope_id)
    WHERE p.currency = d.currency
       OR (d.admission AND p.mode = 'ENFORCE' AND p.currency IS DISTINCT FROM d.currency)
    ORDER BY p.scope <> 'PLATFORM', p.scope, p.scope_id, p.currency FOR KEY SHARE OF p
  LOOP
    IF policy.currency IS DISTINCT FROM policy.requested_currency THEN
      IF NOT EXISTS (
        SELECT FROM public.inference_risk_limits p
        WHERE p.scope = policy.scope AND p.scope_id = policy.scope_id
          AND p.currency = policy.requested_currency AND p.mode = 'ENFORCE'
      ) THEN
        RAISE EXCEPTION USING ERRCODE = 'PGR01', MESSAGE = 'No inference cost budget for currency';
      END IF;
      CONTINUE;
    END IF;
    UPDATE public.inference_risk_totals
      SET pending_atoms = pending_atoms + policy.pending, invalid_claims = invalid_claims + policy.invalid
      WHERE scope = policy.scope AND scope_id = policy.scope_id AND currency = policy.currency
      RETURNING * INTO totals;
    IF NOT FOUND THEN RAISE EXCEPTION 'Missing inference risk totals'; END IF;
    IF NOT policy.admission THEN CONTINUE; END IF;
    exposure := totals.pending_atoms + totals.booked_atoms;
    IF totals.invalid_claims > 0 OR exposure > policy.max_exposure_atoms OR policy.costs[1] > policy.max_request_atoms THEN
      IF policy.mode = 'ENFORCE' THEN
        RAISE EXCEPTION USING ERRCODE = 'PGR01', MESSAGE = 'Inference cost budget exhausted',
          DETAIL = format('request %s scope %s currency %s total %s request cost %s invalid %s',
            policy.request_ids[1], policy.scope, policy.currency, exposure, policy.costs[1], totals.invalid_claims);
      END IF;
      FOR item IN
        SELECT * FROM unnest(policy.request_ids, policy.costs) AS batch(request_id, cost)
        WHERE totals.invalid_claims > 0 OR exposure > policy.max_exposure_atoms OR cost > policy.max_request_atoms
      LOOP
        RAISE LOG 'Inference risk shadow request % scope % currency % total % request cost % invalid %',
          item.request_id, policy.scope, policy.currency, exposure, item.cost, totals.invalid_claims;
      END LOOP;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

DROP TRIGGER check_inference_risk ON public.billing_holds;
CREATE TRIGGER inference_risk_add AFTER INSERT ON public.billing_holds
  REFERENCING NEW TABLE AS next_holds FOR EACH STATEMENT EXECUTE FUNCTION public.check_inference_risk();
CREATE TRIGGER inference_risk_change AFTER UPDATE ON public.billing_holds
  REFERENCING OLD TABLE AS prior_holds NEW TABLE AS next_holds
  FOR EACH STATEMENT EXECUTE FUNCTION public.check_inference_risk();
CREATE TRIGGER inference_risk_remove AFTER DELETE ON public.billing_holds
  REFERENCING OLD TABLE AS prior_holds FOR EACH STATEMENT EXECUTE FUNCTION public.check_inference_risk();

REVOKE ALL ON FUNCTION public.prior_inference_cost(uuid,text,text) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.initialize_inference_risk() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.inference_risk_subjects(uuid,uuid) FROM PUBLIC;
REVOKE ALL ON FUNCTION public.book_inference_risk() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_audit') THEN
    GRANT SELECT ON public.inference_risk_totals, public.inference_risk_audit TO stg_audit;
  END IF;
END
$$;
