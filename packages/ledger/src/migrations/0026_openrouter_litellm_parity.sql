ALTER TABLE public.billing_accounts
  ADD COLUMN IF NOT EXISTS routing_preferences jsonb NOT NULL DEFAULT '{}'::jsonb;

ALTER TABLE public.billing_accounts
  DROP CONSTRAINT IF EXISTS billing_accounts_routing_preferences_check;

ALTER TABLE public.billing_accounts
  ADD CONSTRAINT billing_accounts_routing_preferences_check
  CHECK (jsonb_typeof(routing_preferences) = 'object');

ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS rpm integer,
  ADD COLUMN IF NOT EXISTS tpm bigint,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.api_keys
  DROP CONSTRAINT IF EXISTS api_keys_rpm_check;

ALTER TABLE public.api_keys
  ADD CONSTRAINT api_keys_rpm_check CHECK (rpm IS NULL OR rpm > 0);

ALTER TABLE public.api_keys
  DROP CONSTRAINT IF EXISTS api_keys_tpm_check;

ALTER TABLE public.api_keys
  ADD CONSTRAINT api_keys_tpm_check CHECK (tpm IS NULL OR (tpm > 0 AND tpm <= 9007199254740991));

ALTER TABLE public.inference_request_logs
  ADD COLUMN IF NOT EXISTS response_id text,
  ADD COLUMN IF NOT EXISTS app_referer text,
  ADD COLUMN IF NOT EXISTS app_title text,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[];

CREATE INDEX IF NOT EXISTS inference_request_logs_account_started_idx
  ON public.inference_request_logs (billing_account_id, started_at DESC, request_id DESC);

CREATE INDEX IF NOT EXISTS inference_request_logs_response_id_idx
  ON public.inference_request_logs (response_id)
  WHERE response_id IS NOT NULL;
