LOCK TABLE public.channels IN ACCESS EXCLUSIVE MODE;

UPDATE public.channels
SET routing_policy = (routing_policy #>> '{}')::jsonb
WHERE jsonb_typeof(routing_policy) = 'string';

WITH builtin_versions AS (
  SELECT name, (array_agg(id))[1] AS id
  FROM public.plugins
  WHERE builtin AND enabled AND capability = 'PROVIDER' AND jsonb_typeof(provider_config) = 'object'
  GROUP BY name
  HAVING count(*) = 1
)
UPDATE public.channels c
SET provider_plugin_id = p.id
FROM builtin_versions p
WHERE NOT c.enabled AND c.provider_plugin_id IS NULL AND c.kind = p.name;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.channels WHERE provider_plugin_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Resolve unbound channel adapter versions before cutover';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.channels c
    LEFT JOIN public.plugins p ON p.id = c.provider_plugin_id
    WHERE p.capability IS DISTINCT FROM 'PROVIDER'
      OR jsonb_typeof(p.provider_config) IS DISTINCT FROM 'object'
  ) THEN
    RAISE EXCEPTION 'Resolve channel bindings to non-provider revisions before cutover';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.channels
    WHERE jsonb_typeof(routing_policy) <> 'object'
      OR (routing_policy ? 'tags' AND jsonb_typeof(routing_policy->'tags') <> 'array')
  ) THEN
    RAISE EXCEPTION 'Resolve invalid channel routing tags before cutover';
  END IF;
END
$$;

UPDATE public.channels c
SET routing_policy = jsonb_set(
  c.routing_policy, '{tags}', COALESCE(c.routing_policy->'tags', '[]'::jsonb) || to_jsonb(c.kind)
)
WHERE c.kind <> c.id::text
  AND NOT EXISTS (
    SELECT 1 FROM jsonb_array_elements(COALESCE(c.routing_policy->'tags', '[]'::jsonb)) tag
    WHERE jsonb_typeof(tag) = 'string' AND lower((tag #>> '{}') COLLATE "C") = c.kind
  );

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.channels WHERE jsonb_array_length(routing_policy->'tags') > 32
  ) THEN
    RAISE EXCEPTION 'Resolve channel routing tags exceeding capacity before cutover';
  END IF;
END
$$;

ALTER TABLE public.channels RENAME COLUMN provider_plugin_id TO adapter_version_id;
ALTER TABLE public.channels ALTER COLUMN adapter_version_id SET NOT NULL;
ALTER TABLE public.channels DROP COLUMN kind;

ALTER TABLE public.channels DROP CONSTRAINT channels_enabled_provider_binding;
ALTER TABLE public.channels RENAME CONSTRAINT channels_provider_plugin_id_fkey TO channels_adapter_version_id_fkey;
DROP INDEX public.channels_provider_plugin_idx;
CREATE INDEX channels_adapter_version_idx ON public.channels (adapter_version_id);

UPDATE public.outbox_events ev
SET payload = jsonb_set(ev.payload, '{bindings}', (
  SELECT COALESCE(jsonb_agg(
    CASE WHEN binding ? 'provider_plugin_id'
      THEN (binding - 'provider_plugin_id') || jsonb_build_object('adapter_version_id', binding->'provider_plugin_id')
      ELSE binding END
    ORDER BY ordinal
  ) FILTER (WHERE binding->'provider_plugin_id' IS DISTINCT FROM 'null'::jsonb), '[]'::jsonb)
  FROM jsonb_array_elements(ev.payload->'bindings') WITH ORDINALITY AS item(binding, ordinal)
))
WHERE ev.kind = 'catalog.channel_bindings_changed'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(ev.payload->'bindings') binding
    WHERE binding ? 'provider_plugin_id'
  );

UPDATE public.config_releases release
SET changes = (
  SELECT jsonb_agg((
    SELECT jsonb_object_agg(key, CASE WHEN key IN ('before', 'after') AND value ? 'channel_id' AND value ? 'provider_plugin_id'
      THEN (value - 'provider_plugin_id') || jsonb_build_object('adapter_version_id', value->'provider_plugin_id')
      ELSE value END)
    FROM jsonb_each(change)
  ) ORDER BY ordinal)
  FROM jsonb_array_elements(release.changes) WITH ORDINALITY AS entry(change, ordinal)
)
WHERE release.kind = 'PLUGIN'
  AND EXISTS (
    SELECT 1 FROM jsonb_array_elements(release.changes) change
    WHERE (change->'before' ? 'channel_id' AND change->'before' ? 'provider_plugin_id')
       OR (change->'after' ? 'channel_id' AND change->'after' ? 'provider_plugin_id')
  );
