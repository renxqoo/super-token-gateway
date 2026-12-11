DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.model_catalog
    WHERE synced_revision = 0 AND sync_status <> 'SYNCED' AND pending_release_id IS NULL
  ) THEN
    RAISE EXCEPTION 'Resolve unconfirmed model creation before switching to explicit creation identities';
  END IF;
END $$;

ALTER TABLE public.model_catalog ADD COLUMN creation_id uuid;
