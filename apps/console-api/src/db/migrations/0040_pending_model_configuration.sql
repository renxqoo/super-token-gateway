ALTER TABLE public.model_catalog ADD COLUMN pending_configuration jsonb;

UPDATE public.model_catalog
SET pending_configuration = COALESCE(pending_token_bounds, '{}'::jsonb) ||
  CASE WHEN pending_operations IS NULL THEN '{}'::jsonb
       ELSE jsonb_build_object('operations', pending_operations) END
WHERE pending_token_bounds IS NOT NULL OR pending_operations IS NOT NULL;

ALTER TABLE public.model_catalog DROP COLUMN pending_token_bounds, DROP COLUMN pending_operations;
ALTER TABLE public.model_catalog ADD CONSTRAINT model_catalog_pending_configuration_object
  CHECK (pending_configuration IS NULL OR jsonb_typeof(pending_configuration) = 'object');
