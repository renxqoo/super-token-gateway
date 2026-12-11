LOCK TABLE public.channels IN ACCESS EXCLUSIVE MODE;

UPDATE public.channels
SET routing_policy = (routing_policy #>> '{}')::jsonb
WHERE jsonb_typeof(routing_policy) = 'string';

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.channels WHERE provider_plugin_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Resolve unbound channel adapter versions before cutover';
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
