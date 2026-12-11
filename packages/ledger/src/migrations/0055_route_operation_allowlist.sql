DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.routes r
    JOIN public.models m ON m.name = r.model_name
    WHERE cardinality(r.operations) = 0
      OR cardinality(r.operations) <> (SELECT count(DISTINCT operation) FROM unnest(r.operations) AS operation)
      OR NOT r.operations <@ m.operations
      OR (r.operations @> m.operations AND r.operations <> m.operations)
  ) THEN
    RAISE EXCEPTION 'Resolve invalid route operations and conflicting operation order before migration';
  END IF;
END $$;

CREATE TEMP TABLE route_allowlist_migration ON COMMIT DROP AS
SELECT r.id, r.source_revision, jsonb_build_object(
  'route', to_jsonb(r) - ARRAY['priority', 'weight', 'source_revision', 'managed_by_release'],
  'channel_revision', c.config_revision
) AS definition
FROM public.routes r
JOIN public.channels c ON c.id = r.channel_id
WHERE r.managed_by_release;

ALTER TABLE public.routes
  RENAME COLUMN operations TO operation_allowlist;

ALTER TABLE public.routes
  ALTER COLUMN operation_allowlist DROP NOT NULL;

UPDATE public.routes AS r SET operation_allowlist = NULL
FROM public.models m
WHERE r.model_name = m.name AND r.operation_allowlist = m.operations;

ALTER TABLE public.routes ADD CONSTRAINT route_operation_allowlist_check CHECK (
  operation_allowlist IS NULL OR
  (cardinality(operation_allowlist) > 0 AND array_position(operation_allowlist, NULL) IS NULL)
);
