SET LOCAL statement_timeout = '15min';

CREATE INDEX billing_holds_open_supplier_lease_idx
  ON public.billing_holds (supplier_lease_id)
  WHERE supplier_lease_id IS NOT NULL AND state IN ('HELD', 'UNKNOWN');

DO $migration$
DECLARE
  definition text;
  guarded text;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  guarded := replace(definition,
    'SELECT count(*) AS live, count(*) FILTER (',
    'SELECT count(*) FILTER (WHERE attempt->>''state'' IN (''HELD'', ''UNKNOWN'')) AS live,
      bool_and(coalesce(attempt->>''state'' IN (''HELD'', ''UNKNOWN'', ''SETTLED'', ''RELEASED''), false)) AS known_attempts,
      count(*) FILTER (');
  guarded := replace(guarded,
    'FROM jsonb_array_elements(h.supplier_holds) attempt WHERE attempt->>''state'' IN (''HELD'', ''UNKNOWN'')',
    'FROM jsonb_array_elements(h.supplier_holds) attempt');
  guarded := replace(guarded,
    'AND supplier.live = 1 AND supplier.matched = 1',
    'AND supplier.live = 1 AND supplier.matched = 1 AND supplier.known_attempts');
  IF strpos(guarded, 'AS known_attempts') = 0
    OR strpos(guarded, 'attempt WHERE attempt->>''state''') > 0
    OR strpos(guarded, 'AND supplier.known_attempts') = 0
  THEN
    RAISE EXCEPTION 'Cannot require well-formed supplier attempt states';
  END IF;
  EXECUTE guarded;
END
$migration$;
