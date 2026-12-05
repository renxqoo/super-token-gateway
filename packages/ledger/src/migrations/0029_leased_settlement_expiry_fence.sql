DO $migration$
DECLARE
  definition text;
  fenced text;
BEGIN
  SELECT pg_get_functiondef('public.commit_leased_batch(
    uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],uuid[],
    uuid[],uuid[],uuid[],text[],text[],text[],uuid[],uuid[],text[],text[],numeric[],
    numeric[],text[],text[],text[],timestamptz,timestamptz,timestamptz
  )'::regprocedure) INTO definition;

  fenced := replace(definition,
    'wl.earliest_lot_expires_at,',
    'wl.expires_at, wl.earliest_lot_expires_at,');
  fenced := replace(fenced,
    'SELECT sl.ctid, sl.id, sl.state, sl.remaining_atoms, sl.account_id, sl.currency',
    'SELECT sl.ctid, sl.id, sl.state, sl.expires_at, sl.remaining_atoms, sl.account_id, sl.currency');
  fenced := replace(fenced,
    'OR wl.state <> ''ACTIVE''',
    'OR wl.state <> ''ACTIVE'' OR wl.expires_at <= clock_timestamp()');
  fenced := replace(fenced,
    'OR sl.state <> ''ACTIVE''',
    'OR sl.state <> ''ACTIVE'' OR sl.expires_at <= clock_timestamp()');
  fenced := replace(fenced,
    'wl.earliest_lot_expires_at <= p_now',
    'wl.earliest_lot_expires_at <= clock_timestamp()');
  fenced := replace(fenced,
    'WHEN l.expires_at < p_renew_threshold THEN',
    'WHEN l.expires_at > clock_timestamp() AND l.expires_at < p_renew_threshold THEN');

  fenced := replace(fenced,
    'l.expires_at < p_renew_threshold',
    'l.expires_at < clock_timestamp() + (p_renew_threshold - p_now)');
  fenced := replace(fenced,
    'GREATEST(l.expires_at, p_next_expires_at)',
    'GREATEST(l.expires_at, clock_timestamp() + (p_next_expires_at - p_now))');

  IF fenced = definition
    OR strpos(fenced, 'wl.expires_at <= clock_timestamp()') = 0
    OR strpos(fenced, 'sl.expires_at <= clock_timestamp()') = 0
    OR strpos(fenced, 'l.expires_at < p_renew_threshold') <> 0
    OR strpos(fenced, 'GREATEST(l.expires_at, p_next_expires_at)') <> 0
    OR strpos(fenced, 'clock_timestamp() + (p_next_expires_at - p_now)') = 0
  THEN
    RAISE EXCEPTION 'Cannot install leased settlement expiry fence';
  END IF;
  EXECUTE fenced;
END
$migration$;
