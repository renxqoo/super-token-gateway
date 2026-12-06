CREATE FUNCTION public.wallet_lease_hold_is_exclusive(
  hold_wallet_id uuid, lease_wallet_id uuid, credit_atoms numeric, lot_allocations jsonb
) RETURNS boolean
LANGUAGE sql IMMUTABLE PARALLEL SAFE
AS $$
  SELECT coalesce(hold_wallet_id = lease_wallet_id AND credit_atoms = 0 AND lot_allocations = '[]'::jsonb, false)
$$;

DO $migration$
DECLARE
  definition text;
  scoped text;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  scoped := replace(definition,
    'coalesce(bool_and(oh.wallet_id = wl.wallet_id AND oh.credit_atoms = 0), true) AS valid_claims',
    'coalesce(bool_and(public.wallet_lease_hold_is_exclusive(oh.wallet_id, wl.wallet_id, oh.credit_atoms, oh.lot_allocations)) FILTER (WHERE oh.request_id IS NOT NULL), true) AS valid_claims');
  IF scoped IS NOT DISTINCT FROM definition THEN
    RAISE EXCEPTION 'Cannot install exact wallet lease claim check';
  END IF;
  EXECUTE scoped;
END
$migration$;
