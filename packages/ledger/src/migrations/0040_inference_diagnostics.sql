ALTER TABLE public.inference_request_logs ADD COLUMN diagnostics jsonb;
ALTER TABLE public.billing_holds ADD COLUMN reconciliation_reason text;

CREATE TABLE public.inference_attempt_diagnostics (
    attempt_id uuid PRIMARY KEY,
    request_id uuid NOT NULL,
    write_version integer NOT NULL CHECK (write_version > 0),
    details jsonb NOT NULL CHECK (jsonb_typeof(details) = 'object')
);

CREATE INDEX inference_attempt_diagnostics_request_idx
    ON public.inference_attempt_diagnostics (request_id);
