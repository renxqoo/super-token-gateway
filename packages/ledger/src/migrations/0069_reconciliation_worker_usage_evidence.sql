DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stg_worker') THEN
    GRANT SELECT (attempt_id, request_id, details)
      ON public.inference_attempt_diagnostics TO stg_worker;
  END IF;
END
$$;
