CREATE OR REPLACE FUNCTION public.publish_outbox_batch(
  p_event_ids uuid[],
  p_kinds text[],
  p_request_ids uuid[],
  p_billing_account_ids uuid[],
  p_payloads jsonb[]
) RETURNS void
    LANGUAGE plpgsql
    SECURITY DEFINER
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  v_len INTEGER;
  v_acct_ids UUID[];
  v_acct_shards SMALLINT[];
  v_shards SMALLINT[];
  v_shard SMALLINT;
BEGIN
  IF p_event_ids IS NULL THEN
    RETURN;
  END IF;
  v_len := cardinality(p_event_ids);
  IF v_len = 0 THEN
    RETURN;
  END IF;
  IF cardinality(p_kinds) IS DISTINCT FROM v_len
    OR cardinality(p_request_ids) IS DISTINCT FROM v_len
    OR cardinality(p_billing_account_ids) IS DISTINCT FROM v_len
    OR cardinality(p_payloads) IS DISTINCT FROM v_len
  THEN
    RAISE EXCEPTION 'publish_outbox_batch array length mismatch' USING ERRCODE = '2202E';
  END IF;

  SELECT
    array_agg(d.id),
    array_agg(d.shard),
    array_agg(DISTINCT d.shard ORDER BY d.shard)
  INTO v_acct_ids, v_acct_shards, v_shards
  FROM (
    SELECT u.id, public.outbox_shard(u.id) AS shard
    FROM (SELECT DISTINCT unnest(p_billing_account_ids) AS id) u
  ) d;

  FOREACH v_shard IN ARRAY v_shards LOOP
    PERFORM pg_advisory_xact_lock(81442591, 100 + v_shard::integer);
  END LOOP;

  WITH ordered AS MATERIALIZED (
    SELECT
      u.event_id,
      u.kind,
      u.request_id,
      u.billing_account_id,
      COALESCE(sm.shard, public.outbox_shard(NULL::uuid)) AS shard,
      u.payload,
      u.ord
    FROM unnest(p_event_ids, p_kinds, p_request_ids, p_billing_account_ids, p_payloads)
      WITH ORDINALITY AS u(event_id, kind, request_id, billing_account_id, payload, ord)
    LEFT JOIN unnest(v_acct_ids, v_acct_shards) AS sm(id, shard)
      ON sm.id = u.billing_account_id
    ORDER BY shard ASC, u.request_id ASC, u.ord ASC
  )
  INSERT INTO public.outbox_events (seq, shard, event_id, kind, request_id, billing_account_id, payload)
  SELECT
    nextval('public.outbox_events_seq_seq'),
    ordered.shard,
    ordered.event_id,
    ordered.kind,
    ordered.request_id,
    ordered.billing_account_id,
    ordered.payload
  FROM ordered;
END;
$$;
