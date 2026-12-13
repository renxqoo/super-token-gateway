ALTER TABLE public.billing_holds ADD COLUMN delivery_review jsonb
  CHECK (delivery_review IS NULL OR (jsonb_typeof(delivery_review) = 'object'
    AND delivery_review ? 'reason' AND delivery_review->>'reason' IN ('NO_OUTPUT','UNCONFIRMED')));

CREATE INDEX billing_holds_delivery_review_idx ON public.billing_holds (created_at, request_id)
  WHERE delivery_review IS NOT NULL AND NOT (delivery_review ? 'decision');

CREATE INDEX inference_request_logs_incomplete_idx ON public.inference_request_logs (started_at, request_id)
  WHERE (status IS NULL OR status>=400) AND (diagnostics->>'business_output') IS DISTINCT FROM 'true';

DO $$
BEGIN
  IF to_regrole('stg_worker') IS NOT NULL THEN
    GRANT UPDATE (delivery_review) ON public.billing_holds TO stg_worker;
    GRANT SELECT (request_id, started_at, status, diagnostics) ON public.inference_request_logs TO stg_worker;
  END IF;
  IF to_regrole('stg_data') IS NOT NULL THEN
    GRANT UPDATE (delivery_review) ON public.billing_holds TO stg_data;
  END IF;
  IF to_regrole('stg_control') IS NOT NULL THEN
    GRANT UPDATE (delivery_review) ON public.billing_holds TO stg_control;
  END IF;
END $$;
