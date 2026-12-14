ALTER TABLE public.model_catalog
  ADD COLUMN catalog_metadata jsonb NOT NULL DEFAULT '{}'::jsonb;
