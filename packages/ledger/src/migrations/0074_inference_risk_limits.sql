SET LOCAL statement_timeout = '15min';

CREATE TABLE public.inference_risk_limits (
  scope text NOT NULL CHECK (scope IN ('PLATFORM', 'BILLING_ACCOUNT', 'SUPPLIER')),
  scope_id text NOT NULL,
  currency text NOT NULL CHECK (currency <> ''),
  mode text NOT NULL CHECK (mode IN ('SHADOW', 'ENFORCE')),
  cost_since timestamptz NOT NULL DEFAULT '-infinity',
  max_exposure_atoms numeric(38,0) NOT NULL CHECK (max_exposure_atoms BETWEEN 0 AND 99999999999999999999999999999999999999),
  max_request_atoms numeric(38,0) NOT NULL CHECK (max_request_atoms BETWEEN 0 AND max_exposure_atoms),
  PRIMARY KEY (scope, scope_id, currency),
  CHECK (CASE WHEN scope = 'PLATFORM' THEN scope_id = '*' ELSE scope_id = scope_id::uuid::text END),
  CHECK (cost_since <= statement_timestamp())
);

CREATE INDEX billing_holds_supplier_risk_idx ON public.billing_holds (billing_account_id)
  WHERE (state IN ('HELD', 'UNKNOWN', 'CONFLICT') AND supplier_holds @> '[{"state":"HELD"}]')
    OR supplier_holds @> '[{"state":"UNKNOWN"}]';

CREATE INDEX billing_charges_supplier_journal_idx ON public.billing_charges (supplier_journal_id)
  WHERE supplier_journal_id IS NOT NULL;

CREATE INDEX funding_operations_supplier_risk_idx ON public.funding_operations (currency, created_at)
  WHERE side = 'SUPPLIER' AND kind = 'SUPPLIER_ADJUST'
    AND external_ref LIKE 'supplier-overrun:%' AND amount_atoms < 0;

CREATE INDEX ledger_entries_supplier_risk_idx ON public.ledger_entries (currency, created_at, entity_id)
  INCLUDE (request_id, atoms)
  WHERE side = 'SUPPLIER' AND kind = 'SUPPLIER_COST' AND account = 'upstream:expense';

CREATE VIEW public.inference_risk_exposure AS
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
  SELECT coalesce(e.request_id, c.request_id), coalesce(h.billing_account_id, c.billing_account_id),
    e.entity_id, e.currency, e.created_at, coalesce(c.supplier_cost_atoms, e.atoms), e.kind
  FROM public.ledger_entries e
  LEFT JOIN public.billing_holds h ON h.request_id = e.request_id
  LEFT JOIN public.billing_charges c ON e.request_id IS NULL AND c.supplier_journal_id = e.journal_id
  WHERE e.side = 'SUPPLIER' AND e.kind = 'SUPPLIER_COST' AND e.account = 'upstream:expense'
  UNION ALL
  SELECT h.request_id, h.billing_account_id, f.entity_id, f.currency, f.created_at,
    -f.amount_atoms, 'OVERRUN_INCREASE'
  FROM public.funding_operations f
  JOIN public.billing_holds h ON h.request_id = split_part(f.external_ref, ':', 2)::uuid
  WHERE f.side = 'SUPPLIER' AND f.kind = 'SUPPLIER_ADJUST'
    AND f.external_ref LIKE 'supplier-overrun:%' AND f.amount_atoms < 0;

CREATE FUNCTION public.serialize_inference_risk_policy() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  LOCK TABLE public.billing_holds IN SHARE ROW EXCLUSIVE MODE;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.serialize_inference_risk_policy() FROM PUBLIC;

CREATE TRIGGER serialize_inference_risk_policy BEFORE INSERT OR UPDATE OR DELETE OR TRUNCATE
  ON public.inference_risk_limits FOR EACH STATEMENT
  EXECUTE FUNCTION public.serialize_inference_risk_policy();

CREATE FUNCTION public.check_inference_risk() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  attempt jsonb;
  policy public.inference_risk_limits%ROWTYPE;
  previous jsonb := CASE WHEN TG_OP = 'UPDATE' THEN OLD.supplier_holds ELSE '[]'::jsonb END;
  exposure numeric;
  request_cost numeric;
  invalid boolean;
  covered boolean;
  enforced boolean;
  subject text;
BEGIN
  IF NOT NEW.supplier_holds @> '[{"state":"HELD"}]' OR NEW.supplier_holds = previous THEN
    RETURN NULL;
  END IF;
  IF NOT EXISTS (SELECT FROM public.inference_risk_limits) THEN RETURN NULL; END IF;
  FOR attempt IN
    SELECT a FROM jsonb_array_elements(NEW.supplier_holds) a
    WHERE a->>'state' = 'HELD' AND NOT EXISTS (
      SELECT FROM jsonb_array_elements(previous) p
      WHERE p->>'state' = 'HELD' AND p->>'attempt_id' = a->>'attempt_id'
        AND p->>'account_id' = a->>'account_id' AND p->>'currency' = a->>'currency'
        AND p->>'held_atoms' = a->>'held_atoms'
    )
  LOOP
    IF current_setting('transaction_isolation') <> 'read committed' THEN
      RAISE EXCEPTION 'Inference limits require read committed isolation';
    END IF;
    FOREACH subject IN ARRAY ARRAY['PLATFORM','BILLING_ACCOUNT','SUPPLIER']
    LOOP
      covered := false;
      enforced := false;
      FOR policy IN
        SELECT * FROM public.inference_risk_limits
        WHERE scope = subject AND scope_id = CASE subject
          WHEN 'PLATFORM' THEN '*'
          WHEN 'BILLING_ACCOUNT' THEN NEW.billing_account_id::text
          ELSE (attempt->>'account_id')::uuid::text END
        ORDER BY currency FOR UPDATE
      LOOP
        enforced := enforced OR policy.mode = 'ENFORCE';
        IF policy.currency IS DISTINCT FROM attempt->>'currency' THEN CONTINUE; END IF;
        covered := policy.mode = 'ENFORCE';
        SELECT coalesce(sum(atoms) FILTER (WHERE booked_at IS NULL OR booked_at >= policy.cost_since), 0),
          coalesce(sum(atoms) FILTER (WHERE request_id = NEW.request_id), 0),
          bool_or(atoms IS NULL OR atoms < 0)
        INTO exposure, request_cost, invalid
        FROM public.inference_risk_exposure
        WHERE currency = policy.currency
          AND (booked_at IS NULL OR booked_at >= policy.cost_since OR request_id = NEW.request_id)
          AND (subject = 'PLATFORM'
            OR (subject = 'BILLING_ACCOUNT' AND billing_account_id::text = policy.scope_id)
            OR (subject = 'SUPPLIER' AND supplier_id::text = policy.scope_id));
        IF invalid OR exposure > policy.max_exposure_atoms OR request_cost > policy.max_request_atoms THEN
          IF covered THEN
            RAISE EXCEPTION USING ERRCODE = 'PGR01', MESSAGE = 'Inference cost budget exhausted',
              DETAIL = format('request %s scope %s currency %s total %s request cost %s invalid %s',
                NEW.request_id, subject, policy.currency, exposure, request_cost, invalid);
          END IF;
          RAISE LOG 'Inference risk shadow request % scope % currency % total % request cost % invalid %',
            NEW.request_id, subject, policy.currency, exposure, request_cost, invalid;
        END IF;
      END LOOP;
      IF enforced AND NOT covered THEN
        RAISE EXCEPTION USING ERRCODE = 'PGR01', MESSAGE = 'No inference cost budget for currency';
      END IF;
    END LOOP;
  END LOOP;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.check_inference_risk() FROM PUBLIC;

CREATE TRIGGER check_inference_risk AFTER INSERT OR UPDATE OF supplier_holds ON public.billing_holds
  FOR EACH ROW EXECUTE FUNCTION public.check_inference_risk();

DO $$
BEGIN
  IF EXISTS (SELECT FROM pg_roles WHERE rolname = 'stg_audit') THEN
    GRANT SELECT ON public.inference_risk_limits, public.inference_risk_exposure TO stg_audit;
  END IF;
END
$$;
