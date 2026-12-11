DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.route_release_requests
    WHERE state = 'PENDING' AND (intent #>> '{}')::jsonb #> '{model,category}' IS NOT NULL
  ) THEN
    RAISE EXCEPTION 'Finish pending model releases before removing the stored model category';
  END IF;
END
$$;

UPDATE public.route_release_requests
SET intent = (intent #>> '{}')::jsonb #- '{model,category}'
WHERE (intent #>> '{}')::jsonb #> '{model,category}' IS NOT NULL;

ALTER TABLE public.model_catalog DROP COLUMN category;
