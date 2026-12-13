SET LOCAL statement_timeout = '15min';

CREATE INDEX wallets_collect_debt_idx ON public.wallets (id) WHERE debt_atoms > 0;

LOCK TABLE public.billing_holds IN SHARE ROW EXCLUSIVE MODE;

CREATE TABLE public.direct_supplier_totals (
  account_id uuid NOT NULL,
  currency text NOT NULL,
  cell smallint NOT NULL,
  held_atoms numeric NOT NULL CHECK (held_atoms >= 0),
  invalid_claims bigint NOT NULL CHECK (invalid_claims >= 0),
  PRIMARY KEY (account_id, currency, cell)
) WITH (fillfactor=70);

CREATE FUNCTION public.direct_supplier_claims(attempts jsonb)
RETURNS TABLE(account_id uuid, currency text, cell smallint, atoms numeric)
LANGUAGE sql IMMUTABLE STRICT PARALLEL SAFE ROWS 1 AS $$
  SELECT (entry->>'account_id')::uuid, entry->>'currency',
    (entry->>'cell')::numeric::smallint,
    CASE WHEN jsonb_typeof(entry->'held_atoms') = 'string'
      AND entry->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$'
      THEN (entry->>'held_atoms')::numeric END
  FROM jsonb_array_elements(attempts) entry
  WHERE entry->>'state' IN ('HELD', 'UNKNOWN')
    AND entry->>'account_id' ~ '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
    AND entry->>'currency' ~ '^[A-Z]{3,8}$'
    AND ((jsonb_typeof(entry->'cell') = 'number' AND entry->>'cell' ~ '^(1[0-5]|[0-9])([.]0+)?$')
         OR (jsonb_typeof(entry->'cell') = 'string' AND entry->>'cell' ~ '^(1[0-5]|[0-9])$'))
$$;

INSERT INTO public.direct_supplier_totals
SELECT c.account_id, c.currency, c.cell, coalesce(sum(c.atoms), 0), count(*) - count(c.atoms)
FROM public.billing_holds h
CROSS JOIN LATERAL public.direct_supplier_claims(h.supplier_holds) c
WHERE h.supplier_lease_id IS NULL
  AND (h.supplier_holds @> '[{"state":"HELD"}]' OR h.supplier_holds @> '[{"state":"UNKNOWN"}]')
GROUP BY c.account_id, c.currency, c.cell;

CREATE FUNCTION public.maintain_direct_supplier_totals()
RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous jsonb[];
  current_claims jsonb[];
  delta record;
BEGIN
  IF TG_OP = 'TRUNCATE' THEN
    DELETE FROM public.direct_supplier_totals;
    RETURN NULL;
  END IF;
  IF TG_OP <> 'INSERT' THEN
    SELECT array_agg(supplier_holds) INTO previous
    FROM prior_holds WHERE supplier_lease_id IS NULL;
  END IF;
  IF TG_OP <> 'DELETE' THEN
    SELECT array_agg(supplier_holds) INTO current_claims
    FROM next_holds WHERE supplier_lease_id IS NULL;
  END IF;
  IF previous IS NOT DISTINCT FROM current_claims THEN
    RETURN NULL;
  END IF;
  FOR delta IN
    SELECT account_id, currency, cell, sum(coalesce(atoms, 0) * sign) AS held,
      coalesce(sum(sign) FILTER (WHERE atoms IS NULL), 0) AS invalid
    FROM (
      SELECT attempts, -1 AS sign FROM unnest(previous) attempts
      UNION ALL
      SELECT attempts, 1 AS sign FROM unnest(current_claims) attempts
    ) changes
    CROSS JOIN LATERAL public.direct_supplier_claims(attempts) claims
    GROUP BY account_id, currency, cell ORDER BY account_id, currency, cell
  LOOP
    IF delta.held = 0 AND delta.invalid = 0 THEN CONTINUE; END IF;
    UPDATE public.direct_supplier_totals
    SET held_atoms = held_atoms + delta.held, invalid_claims = invalid_claims + delta.invalid
    WHERE account_id = delta.account_id AND currency = delta.currency AND cell = delta.cell;
    IF NOT FOUND THEN
      INSERT INTO public.direct_supplier_totals AS t
      VALUES (delta.account_id, delta.currency, delta.cell, delta.held, delta.invalid)
      ON CONFLICT (account_id, currency, cell) DO UPDATE SET
        held_atoms = t.held_atoms + excluded.held_atoms,
        invalid_claims = t.invalid_claims + excluded.invalid_claims;
    END IF;
  END LOOP;
  RETURN NULL;
END
$$;

REVOKE ALL ON FUNCTION public.maintain_direct_supplier_totals() FROM PUBLIC;
REVOKE ALL ON FUNCTION public.direct_supplier_claims(jsonb) FROM PUBLIC;

CREATE TRIGGER direct_supplier_totals_add
AFTER INSERT ON public.billing_holds REFERENCING NEW TABLE AS next_holds
FOR EACH STATEMENT EXECUTE FUNCTION public.maintain_direct_supplier_totals();

CREATE TRIGGER direct_supplier_totals_change
AFTER UPDATE ON public.billing_holds REFERENCING OLD TABLE AS prior_holds NEW TABLE AS next_holds
FOR EACH STATEMENT EXECUTE FUNCTION public.maintain_direct_supplier_totals();

CREATE TRIGGER direct_supplier_totals_remove
AFTER DELETE ON public.billing_holds REFERENCING OLD TABLE AS prior_holds
FOR EACH STATEMENT EXECUTE FUNCTION public.maintain_direct_supplier_totals();

CREATE TRIGGER direct_supplier_totals_clear
AFTER TRUNCATE ON public.billing_holds
FOR EACH STATEMENT EXECUTE FUNCTION public.maintain_direct_supplier_totals();

CREATE FUNCTION public.required_supplier_atoms(p_account uuid, p_currency text, p_cell smallint)
RETURNS numeric LANGUAGE sql STABLE STRICT PARALLEL SAFE AS $$
  SELECT CASE WHEN coalesce(d.invalid_claims, 0) = 0 THEN leased.atoms + coalesce(d.held_atoms, 0) END
  FROM (
    SELECT coalesce(sum(l.remaining_atoms + l.spent_atoms), 0) AS atoms
    FROM public.supplier_leases l
    WHERE l.account_id = p_account AND l.currency = p_currency AND l.cell = p_cell AND l.state = 'ACTIVE'
  ) leased
  LEFT JOIN public.direct_supplier_totals d
    ON d.account_id = p_account AND d.currency = p_currency AND d.cell = p_cell
$$;

REVOKE ALL ON FUNCTION public.required_supplier_atoms(uuid, text, smallint) FROM PUBLIC;

DO $migration$
DECLARE
  definition text;
  start_at integer;
  end_at integer;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  start_at := strpos(definition, 'obligations.leased_atoms + direct.atoms AS required_atoms');
  end_at := strpos(definition, '  ), supplier_lease_hold_claims AS (');
  IF start_at = 0 OR end_at <= start_at THEN
    RAISE EXCEPTION 'Cannot replace supplier obligations in leased settlement';
  END IF;
  EXECUTE overlay(definition PLACING
    'public.required_supplier_atoms(c.account_id, c.currency, c.cell) AS required_atoms
    FROM public.supplier_cells c JOIN (
      SELECT DISTINCT account_id, currency, cell FROM supplier_leases
    ) scopes USING (account_id, currency, cell)
' FROM start_at FOR end_at - start_at);
END
$migration$;

DO $$
DECLARE
  role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('stg_data', 'stg_control', 'stg_worker', 'stg_audit')
  LOOP
    EXECUTE format('GRANT SELECT ON public.direct_supplier_totals TO %I', role_name);
    IF role_name <> 'stg_audit' THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.required_supplier_atoms(uuid,text,smallint) TO %I', role_name);
    END IF;
  END LOOP;
END
$$;

DROP INDEX public.billing_holds_direct_single_cell_idx, public.billing_holds_direct_multiple_idx,
  public.billing_holds_direct_supplier_scope_idx;
