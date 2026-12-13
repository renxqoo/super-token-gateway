ALTER TABLE public.inference_request_logs ALTER COLUMN status DROP NOT NULL;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'stg_data') THEN
    GRANT SELECT (billing_request_id, billing_account_id, api_key_id, enterprise_member_id,
      duration_ms, operation, model, channel, channel_id, failure_kind, status, error_code,
      error_message, attempts, response_id, response_id_digest, app_referer, app_title, tags,
      diagnostics) ON public.inference_request_logs TO stg_data;
    GRANT UPDATE (billing_request_id, billing_account_id, api_key_id, enterprise_member_id,
      duration_ms, operation, model, channel, channel_id, failure_kind, status, error_code,
      error_message, attempts, response_id, response_id_digest, app_referer, app_title, tags,
      diagnostics) ON public.inference_request_logs TO stg_data;
  END IF;
END $$;

INSERT INTO public.inference_request_logs (
  request_id, billing_account_id, api_key_id, enterprise_member_id, started_at, duration_ms,
  operation, model, attempts
)
SELECT hold.request_id, hold.billing_account_id, hold.api_key_id, hold.enterprise_member_id,
       hold.created_at, 0, hold.operation, hold.model, '[]'::jsonb
FROM public.billing_holds AS hold
WHERE EXISTS (
  SELECT 1 FROM public.inference_attempt_diagnostics AS attempt
  WHERE attempt.request_id = hold.request_id AND attempt.details->>'dispatch' = 'sent'
)
AND NOT EXISTS (
  SELECT 1 FROM public.inference_request_logs AS log
  WHERE log.request_id = hold.request_id
)
ON CONFLICT DO NOTHING;
