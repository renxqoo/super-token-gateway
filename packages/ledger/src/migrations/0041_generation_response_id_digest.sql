ALTER TABLE public.inference_request_logs ADD COLUMN response_id_digest text;

CREATE INDEX inference_request_logs_response_digest_idx
    ON public.inference_request_logs (billing_account_id, response_id_digest)
    WHERE response_id_digest IS NOT NULL;
