ALTER TABLE public.usage_events
  ADD COLUMN cache_write_tokens numeric NOT NULL DEFAULT 0,
  ALTER COLUMN input_tokens TYPE numeric,
  ALTER COLUMN output_tokens TYPE numeric,
  ALTER COLUMN cached_input_tokens TYPE numeric,
  ALTER COLUMN reasoning_tokens TYPE numeric;

ALTER TABLE public.usage_hourly_rollups
  ALTER COLUMN customer_atoms TYPE numeric,
  ALTER COLUMN supplier_cost_atoms TYPE numeric,
  ADD COLUMN cache_write_tokens numeric NOT NULL DEFAULT 0,
  ALTER COLUMN input_tokens TYPE numeric,
  ALTER COLUMN output_tokens TYPE numeric,
  ALTER COLUMN cached_input_tokens TYPE numeric,
  ALTER COLUMN reasoning_tokens TYPE numeric;

ALTER TABLE public.usage_daily_rollups
  ALTER COLUMN customer_atoms TYPE numeric,
  ALTER COLUMN supplier_cost_atoms TYPE numeric,
  ADD COLUMN cache_write_tokens numeric NOT NULL DEFAULT 0,
  ALTER COLUMN input_tokens TYPE numeric,
  ALTER COLUMN output_tokens TYPE numeric,
  ALTER COLUMN cached_input_tokens TYPE numeric,
  ALTER COLUMN reasoning_tokens TYPE numeric;

CREATE FUNCTION pg_temp.restore_usage_count(value text, stored numeric) RETURNS numeric
LANGUAGE sql IMMUTABLE AS $$
  SELECT CASE WHEN value ~ '^(0|[1-9][0-9]{0,37})$' THEN value::numeric ELSE stored END
$$;

WITH decoded AS MATERIALIZED (
  SELECT event_id, CASE WHEN pg_input_is_valid(payload #>> '{}', 'jsonb')
    THEN (payload #>> '{}')::jsonb END AS document
  FROM public.usage_events WHERE jsonb_typeof(payload) = 'string'
)
UPDATE public.usage_events e SET payload = d.document
FROM decoded d WHERE e.event_id = d.event_id AND jsonb_typeof(d.document) = 'object';

WITH counts AS (
  SELECT event_id,
    pg_temp.restore_usage_count(payload #>> '{usage,input_tokens}', input_tokens) AS input_tokens,
    pg_temp.restore_usage_count(coalesce(payload #>> '{usage,output_tokens}', payload #>> '{usage,reasoning_tokens}'), output_tokens) AS output_tokens,
    pg_temp.restore_usage_count(payload #>> '{usage,cached_input_tokens}', cached_input_tokens) AS cached_input_tokens,
    pg_temp.restore_usage_count(payload #>> '{usage,cache_write_tokens}',
      pg_temp.restore_usage_count(payload #>> '{usage,cache_write_5m_tokens}', 0)
      + pg_temp.restore_usage_count(payload #>> '{usage,cache_write_1h_tokens}', 0)) AS cache_write_tokens,
    pg_temp.restore_usage_count(payload #>> '{usage,reasoning_tokens}', reasoning_tokens) AS reasoning_tokens
  FROM public.usage_events
  WHERE kind = 'billing.settled'
)
UPDATE public.usage_events e SET
  input_tokens = c.input_tokens,
  output_tokens = c.output_tokens,
  cached_input_tokens = c.cached_input_tokens,
  cache_write_tokens = c.cache_write_tokens,
  reasoning_tokens = c.reasoning_tokens
FROM counts c
WHERE e.event_id = c.event_id
  AND (e.input_tokens, e.output_tokens, e.cached_input_tokens, e.cache_write_tokens, e.reasoning_tokens)
      IS DISTINCT FROM (c.input_tokens, c.output_tokens, c.cached_input_tokens, c.cache_write_tokens, c.reasoning_tokens);

CREATE TEMP TABLE exact_hourly_usage ON COMMIT DROP AS
SELECT date_trunc('hour', occurred_at, 'UTC') AS bucket_hour, billing_account_id,
  coalesce(api_key_id::text, '') AS api_key_id, model, operation, currency,
  count(*) AS request_count,
  sum(input_tokens) AS input_tokens,
  sum(output_tokens) AS output_tokens,
  sum(cached_input_tokens) AS cached_input_tokens,
  sum(cache_write_tokens) AS cache_write_tokens,
  sum(reasoning_tokens) AS reasoning_tokens
FROM public.usage_events
WHERE kind = 'billing.settled' AND billing_account_id IS NOT NULL AND model IS NOT NULL AND operation IS NOT NULL
GROUP BY 1, 2, 3, 4, 5, 6;

UPDATE public.usage_hourly_rollups r SET
  input_tokens = t.input_tokens,
  output_tokens = t.output_tokens,
  cached_input_tokens = t.cached_input_tokens,
  cache_write_tokens = t.cache_write_tokens,
  reasoning_tokens = t.reasoning_tokens
FROM exact_hourly_usage t
WHERE r.bucket_hour = t.bucket_hour
  AND (r.billing_account_id, r.api_key_id, r.model, r.operation, r.currency, r.request_count)
    = (t.billing_account_id, t.api_key_id, t.model, t.operation, t.currency, t.request_count)
  AND (r.input_tokens, r.output_tokens, r.cached_input_tokens, r.cache_write_tokens, r.reasoning_tokens)
      IS DISTINCT FROM (t.input_tokens, t.output_tokens, t.cached_input_tokens, t.cache_write_tokens, t.reasoning_tokens);

WITH totals AS (
  SELECT (bucket_hour AT TIME ZONE 'UTC')::date AS bucket_day, billing_account_id, api_key_id,
    model, operation, currency, sum(request_count) AS request_count,
    sum(input_tokens) AS input_tokens,
    sum(output_tokens) AS output_tokens,
    sum(cached_input_tokens) AS cached_input_tokens,
    sum(cache_write_tokens) AS cache_write_tokens,
    sum(reasoning_tokens) AS reasoning_tokens
  FROM exact_hourly_usage GROUP BY 1, 2, 3, 4, 5, 6
)
UPDATE public.usage_daily_rollups r SET
  input_tokens = t.input_tokens,
  output_tokens = t.output_tokens,
  cached_input_tokens = t.cached_input_tokens,
  cache_write_tokens = t.cache_write_tokens,
  reasoning_tokens = t.reasoning_tokens
FROM totals t
WHERE r.bucket_day = t.bucket_day
  AND (r.billing_account_id, r.api_key_id, r.model, r.operation, r.currency, r.request_count)
    = (t.billing_account_id, t.api_key_id, t.model, t.operation, t.currency, t.request_count)
  AND (r.input_tokens, r.output_tokens, r.cached_input_tokens, r.cache_write_tokens, r.reasoning_tokens)
      IS DISTINCT FROM (t.input_tokens, t.output_tokens, t.cached_input_tokens, t.cache_write_tokens, t.reasoning_tokens);

DROP FUNCTION pg_temp.restore_usage_count(text, numeric);
