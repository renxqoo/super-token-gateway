DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.model_catalog m
    WHERE m.pending_release_id IS NULL AND m.desired_revision > m.synced_revision AND m.sync_status <> 'SYNCED'
      AND EXISTS (SELECT 1 FROM public.routes r WHERE r.model_name = m.name)
  ) THEN
    RAISE EXCEPTION 'Resolve unsynced model edits before switching to route operation inheritance';
  END IF;

  IF EXISTS (
    SELECT 1 FROM public.routes r
    JOIN public.model_catalog m ON m.name = r.model_name
    WHERE cardinality(r.operations) = 0
      OR cardinality(r.operations) <> (SELECT count(DISTINCT operation) FROM unnest(r.operations) AS operation)
      OR NOT r.operations <@ m.operations
      OR (r.operations @> m.operations AND r.operations <> m.operations)
  ) THEN
    RAISE EXCEPTION 'Resolve invalid route operations and conflicting operation order before migration';
  END IF;
END $$;

ALTER TABLE public.model_catalog ADD COLUMN pending_operations text[];

UPDATE public.model_catalog
SET pending_operations = operations, operations = '{}'::text[]
WHERE pending_release_id IS NULL AND desired_revision > synced_revision AND sync_status <> 'SYNCED';

ALTER TABLE public.routes
  RENAME COLUMN operations TO operation_allowlist;

ALTER TABLE public.routes
  ALTER COLUMN operation_allowlist DROP NOT NULL;

UPDATE public.routes AS r SET operation_allowlist = NULL
FROM public.model_catalog m
WHERE r.model_name = m.name AND r.operation_allowlist = m.operations;

ALTER TABLE public.routes ADD CONSTRAINT route_operation_allowlist_check CHECK (
  operation_allowlist IS NULL OR
  (cardinality(operation_allowlist) > 0 AND array_position(operation_allowlist, NULL) IS NULL)
);
