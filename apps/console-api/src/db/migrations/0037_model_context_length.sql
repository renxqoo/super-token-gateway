LOCK TABLE public.model_catalog IN ACCESS EXCLUSIVE MODE;

ALTER TABLE public.model_catalog
  ALTER COLUMN context_length DROP DEFAULT,
  ALTER COLUMN context_length DROP NOT NULL,
  ADD COLUMN pending_token_bounds jsonb;

UPDATE public.model_catalog
SET pending_token_bounds = jsonb_build_object('contextLength', context_length, 'maxOutputTokens', max_output_tokens),
    desired_revision = desired_revision + 1,
    sync_status = 'PENDING'
WHERE context_length <> 128000 AND context_length >= max_output_tokens AND pending_release_id IS NULL;

UPDATE public.model_catalog SET context_length = NULL;

ALTER TABLE public.model_catalog ADD CONSTRAINT model_catalog_context_bounds_check
  CHECK (context_length IS NULL OR (context_length <= 100000000 AND context_length >= max_output_tokens));
