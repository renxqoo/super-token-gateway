CREATE TABLE public.inference_request_logs (
    request_id uuid PRIMARY KEY,
    billing_request_id uuid,
    billing_account_id uuid,
    started_at timestamptz NOT NULL,
    duration_ms integer NOT NULL CHECK (duration_ms >= 0),
    operation text NOT NULL,
    model text,
    channel text,
    status smallint NOT NULL CHECK (status BETWEEN 100 AND 599),
    error_code text,
    error_message text,
    attempts jsonb NOT NULL CHECK (jsonb_typeof(attempts) = 'array')
);

CREATE INDEX inference_request_logs_started_idx
    ON public.inference_request_logs (started_at DESC, request_id DESC);
CREATE INDEX inference_request_logs_billing_request_idx
    ON public.inference_request_logs (billing_request_id)
    WHERE billing_request_id IS NOT NULL;
