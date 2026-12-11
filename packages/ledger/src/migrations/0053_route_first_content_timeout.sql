DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.routes
    CROSS JOIN LATERAL (SELECT (retry_policy #>> '{}')::jsonb AS policy) parsed
    CROSS JOIN LATERAL (
      SELECT COALESCE(NULLIF(policy->'first_content_timeout_ms', 'null'::jsonb), policy->'attempt_timeout_ms') AS timeout_value
    ) effective_timeout
    WHERE policy ? 'attempt_timeout_ms'
      AND CASE
        WHEN jsonb_typeof(timeout_value) = 'number' THEN
          (timeout_value #>> '{}')::numeric NOT BETWEEN 100 AND 1800000
          OR trunc((timeout_value #>> '{}')::numeric) <> (timeout_value #>> '{}')::numeric
        ELSE true
      END
  ) THEN
    RAISE EXCEPTION 'Route contains an invalid legacy first-content timeout';
  END IF;
END $$;

CREATE TEMP TABLE route_timeout_migration ON COMMIT DROP AS
SELECT r.id, r.source_revision, jsonb_build_object(
  'route', to_jsonb(r) - ARRAY['priority', 'weight', 'source_revision', 'managed_by_release'],
  'channel_revision', c.config_revision
) AS definition
FROM public.routes r
JOIN public.channels c ON c.id = r.channel_id
WHERE (r.retry_policy #>> '{}')::jsonb ? 'attempt_timeout_ms';

WITH converted AS (
  SELECT id, (policy - 'attempt_timeout_ms') || jsonb_build_object(
    'first_content_timeout_ms',
    COALESCE(NULLIF(policy->'first_content_timeout_ms', 'null'::jsonb), policy->'attempt_timeout_ms')
  ) AS policy
  FROM public.routes
  CROSS JOIN LATERAL (SELECT (retry_policy #>> '{}')::jsonb AS policy) parsed
  WHERE policy ? 'attempt_timeout_ms'
)
UPDATE public.routes AS route
SET retry_policy = converted.policy
FROM converted
WHERE route.id = converted.id;
