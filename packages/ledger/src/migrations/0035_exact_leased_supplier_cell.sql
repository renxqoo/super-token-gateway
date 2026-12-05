DO $migration$
DECLARE
  definition text;
  scoped text;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  scoped := replace(definition,
    'attempt->>''cell'' = sl.cell::text',
    'attempt->''cell'' IN (to_jsonb(sl.cell), to_jsonb(sl.cell::text))');
  IF scoped IS NOT DISTINCT FROM definition THEN
    RAISE EXCEPTION 'Cannot install exact supplier cell check';
  END IF;
  EXECUTE scoped;
END
$migration$;
