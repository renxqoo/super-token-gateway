ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS allowed_ip_cidrs TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN IF NOT EXISTS enforce_ip_allowlist_on_console BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS rpm_limit INTEGER,
  ADD COLUMN IF NOT EXISTS tpm_limit BIGINT;

ALTER TABLE public.organizations
  DROP CONSTRAINT IF EXISTS organizations_allowed_ip_cidrs_len_check,
  ADD CONSTRAINT organizations_allowed_ip_cidrs_len_check
    CHECK (cardinality(allowed_ip_cidrs) <= 128),
  DROP CONSTRAINT IF EXISTS organizations_rpm_limit_check,
  ADD CONSTRAINT organizations_rpm_limit_check
    CHECK (rpm_limit IS NULL OR rpm_limit >= 0),
  DROP CONSTRAINT IF EXISTS organizations_tpm_limit_check,
  ADD CONSTRAINT organizations_tpm_limit_check
    CHECK (tpm_limit IS NULL OR tpm_limit >= 0);

ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS allowed_ip_cidrs TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.api_keys
  DROP CONSTRAINT IF EXISTS api_keys_allowed_ip_cidrs_len_check,
  ADD CONSTRAINT api_keys_allowed_ip_cidrs_len_check
    CHECK (cardinality(allowed_ip_cidrs) <= 128);

ALTER TABLE public.models
  ADD COLUMN IF NOT EXISTS default_rpm_limit INTEGER,
  ADD COLUMN IF NOT EXISTS default_tpm_limit BIGINT,
  ADD COLUMN IF NOT EXISTS default_max_concurrency INTEGER;

ALTER TABLE public.models
  DROP CONSTRAINT IF EXISTS models_default_rpm_limit_check,
  ADD CONSTRAINT models_default_rpm_limit_check
    CHECK (default_rpm_limit IS NULL OR default_rpm_limit >= 1),
  DROP CONSTRAINT IF EXISTS models_default_tpm_limit_check,
  ADD CONSTRAINT models_default_tpm_limit_check
    CHECK (default_tpm_limit IS NULL OR default_tpm_limit >= 1),
  DROP CONSTRAINT IF EXISTS models_default_max_concurrency_check,
  ADD CONSTRAINT models_default_max_concurrency_check
    CHECK (default_max_concurrency IS NULL OR default_max_concurrency >= 1);

CREATE TABLE public.rate_limit_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  scope_type TEXT NOT NULL,
  scope_id UUID NOT NULL,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  api_key_id UUID REFERENCES public.api_keys(id) ON DELETE CASCADE,
  model_id UUID NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  rpm_limit INTEGER,
  tpm_limit BIGINT,
  max_concurrency INTEGER,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT rate_limit_overrides_scope_type_check CHECK (scope_type IN ('ORG', 'API_KEY')),
  CONSTRAINT rate_limit_overrides_scope_ref_check CHECK (
    (scope_type = 'ORG' AND api_key_id IS NULL AND scope_id = organization_id)
    OR (scope_type = 'API_KEY' AND api_key_id IS NOT NULL AND scope_id = api_key_id)
  ),
  CONSTRAINT rate_limit_overrides_any_limit_check CHECK (
    rpm_limit IS NOT NULL OR tpm_limit IS NOT NULL OR max_concurrency IS NOT NULL
  ),
  CONSTRAINT rate_limit_overrides_rpm_limit_check CHECK (
    rpm_limit IS NULL OR (scope_type = 'ORG' AND rpm_limit >= 0) OR (scope_type = 'API_KEY' AND rpm_limit >= 1)
  ),
  CONSTRAINT rate_limit_overrides_tpm_limit_check CHECK (
    tpm_limit IS NULL OR (scope_type = 'ORG' AND tpm_limit >= 0) OR (scope_type = 'API_KEY' AND tpm_limit >= 1)
  ),
  CONSTRAINT rate_limit_overrides_max_concurrency_check CHECK (
    max_concurrency IS NULL OR (scope_type = 'ORG' AND max_concurrency >= 0) OR (scope_type = 'API_KEY' AND max_concurrency >= 1)
  ),
  CONSTRAINT rate_limit_overrides_scope_model_uidx UNIQUE (scope_type, scope_id, model_id)
);

CREATE INDEX rate_limit_overrides_org_scope_idx
  ON public.rate_limit_overrides (organization_id, scope_type);
CREATE INDEX rate_limit_overrides_model_idx
  ON public.rate_limit_overrides (model_id);

ALTER TABLE public.usage_monitor_findings
  DROP CONSTRAINT usage_monitor_findings_rule_code_check,
  ADD CONSTRAINT usage_monitor_findings_rule_code_check CHECK (
    rule_code IN ('SPEND_SPIKE', 'ERROR_BURST', 'HIGH_REJECT_RATE', 'KEY_ABUSE', 'IP_BLOCK_BURST')
  );
