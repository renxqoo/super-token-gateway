ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS disabled_by_platform_admin boolean NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS api_keys_member_user_idx
  ON public.api_keys (member_user_id)
  WHERE member_user_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS channel_keys_cooldown_idx
  ON public.channel_keys (cooldown_until ASC, id ASC)
  WHERE cooldown_until IS NOT NULL;

CREATE INDEX IF NOT EXISTS mail_jobs_token_hash_idx
  ON public.mail_jobs ((payload->>'token_hash'))
  WHERE payload ? 'token_hash';

ALTER TABLE public.mail_jobs DROP CONSTRAINT IF EXISTS mail_jobs_template_check;
ALTER TABLE public.mail_jobs
  ADD CONSTRAINT mail_jobs_template_check
  CHECK (template IN ('ORG_INVITE', 'ALERT', 'PASSWORD_RESET', 'EMAIL_VERIFY', 'ACCOUNT_ACTIVATION'));

CREATE UNIQUE INDEX IF NOT EXISTS price_versions_wildcard_scope_version_uidx
  ON public.price_versions (operation, side, currency, version)
  WHERE model_id IS NULL;
