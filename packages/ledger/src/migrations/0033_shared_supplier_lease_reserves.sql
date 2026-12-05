DO $migration$
DECLARE
  definition text;
  guarded text;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  guarded := replace(definition,
    'sc.reserved_atoms >= sl.remaining_atoms + sl.spent_atoms',
    'sc.reserved_atoms >= sc.leased_atoms');
  guarded := replace(guarded,
    'JOIN public.supplier_cells sc ON sc.account_id = sl.account_id AND sc.currency = sl.currency AND sc.cell = sl.cell',
    'JOIN supplier_funding sc ON sc.account_id = sl.account_id AND sc.currency = sl.currency AND sc.cell = sl.cell');
  guarded := replace(guarded,
    '  SELECT r.request_id
  FROM requested r',
    '  , supplier_funding AS MATERIALIZED (
    SELECT c.account_id, c.currency, c.cell, c.reserved_atoms, obligations.leased_atoms
    FROM public.supplier_cells c JOIN (
      SELECT DISTINCT account_id, currency, cell FROM public.supplier_leases
      WHERE id = ANY(p_supplier_lease_ids) AND state = ''ACTIVE''
    ) scopes USING (account_id, currency, cell)
    CROSS JOIN LATERAL (
      SELECT coalesce(sum(l.remaining_atoms + l.spent_atoms), 0) AS leased_atoms
      FROM public.supplier_leases l
      WHERE l.account_id = c.account_id AND l.currency = c.currency AND l.cell = c.cell AND l.state = ''ACTIVE''
    ) obligations
  )
  SELECT r.request_id
  FROM requested r');
  IF strpos(guarded, 'sc.reserved_atoms >= sc.leased_atoms') = 0
    OR strpos(guarded, 'JOIN supplier_funding sc') = 0
    OR strpos(guarded, 'supplier_funding AS MATERIALIZED') = 0
  THEN
    RAISE EXCEPTION 'Cannot install shared supplier reserve check';
  END IF;
  EXECUTE guarded;
END
$migration$;
