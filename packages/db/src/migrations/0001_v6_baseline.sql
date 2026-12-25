CREATE TABLE IF NOT EXISTS public.schema_migrations (
  version INTEGER PRIMARY KEY,
  checksum TEXT NOT NULL,
  manifest JSONB NOT NULL,
  applied_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE public.users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  email TEXT NOT NULL UNIQUE,
  email_verified BOOLEAN NOT NULL DEFAULT false,
  password_hash TEXT,
  name TEXT NOT NULL DEFAULT '',
  avatar_url TEXT,
  role TEXT NOT NULL DEFAULT 'USER',
  disabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT users_email_lower_check CHECK (email = lower(email)),
  CONSTRAINT users_role_check CHECK (role IN ('USER', 'SUPER_ADMIN'))
);

CREATE TABLE public.oauth_accounts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider TEXT NOT NULL,
  provider_account_id TEXT NOT NULL,
  email TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT oauth_accounts_provider_check CHECK (provider IN ('github', 'google')),
  CONSTRAINT oauth_accounts_email_lower_check CHECK (email = lower(email)),
  CONSTRAINT oauth_accounts_provider_account_uidx UNIQUE (provider, provider_account_id)
);

CREATE INDEX oauth_accounts_user_idx ON public.oauth_accounts (user_id);

CREATE TABLE public.sessions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  audience TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  ip TEXT,
  user_agent TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT sessions_audience_check CHECK (audience IN ('client', 'admin'))
);

CREATE INDEX sessions_user_idx ON public.sessions (user_id);
CREATE INDEX sessions_expires_at_idx ON public.sessions (expires_at);

CREATE TABLE public.organizations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL DEFAULT 'PERSONAL',
  settlement_currency TEXT NOT NULL,
  referral_code TEXT NOT NULL UNIQUE,
  referred_by_org_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  min_balance_atoms BIGINT NOT NULL DEFAULT 0,
  max_concurrency INTEGER NOT NULL DEFAULT 20,
  disabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT organizations_kind_check CHECK (kind IN ('PERSONAL', 'TEAM')),
  CONSTRAINT organizations_currency_check CHECK (settlement_currency IN ('USD', 'POINTS')),
  CONSTRAINT organizations_not_self_referred_check CHECK (referred_by_org_id <> id),
  CONSTRAINT organizations_max_concurrency_check CHECK (max_concurrency >= 1)
);

CREATE OR REPLACE FUNCTION public.lock_organization_settlement_currency() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
BEGIN
  IF NEW.settlement_currency IS DISTINCT FROM OLD.settlement_currency THEN
    RAISE EXCEPTION 'organizations.settlement_currency is immutable'
      USING ERRCODE = 'P0409';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER organizations_lock_settlement_currency
  BEFORE UPDATE ON public.organizations
  FOR EACH ROW
  EXECUTE FUNCTION public.lock_organization_settlement_currency();

CREATE TABLE public.org_members (
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  role TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, user_id),
  CONSTRAINT org_members_role_check CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER'))
);

CREATE INDEX org_members_user_idx ON public.org_members (user_id);

CREATE TABLE public.org_invitations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  invited_by_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  email TEXT NOT NULL,
  role TEXT NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  accepted_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT org_invitations_email_lower_check CHECK (email = lower(email)),
  CONSTRAINT org_invitations_role_check CHECK (role IN ('OWNER', 'ADMIN', 'MEMBER'))
);

CREATE INDEX org_invitations_org_idx ON public.org_invitations (organization_id);
CREATE INDEX org_invitations_invited_by_idx ON public.org_invitations (invited_by_user_id);
CREATE INDEX org_invitations_email_idx ON public.org_invitations (email);

CREATE TABLE public.api_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  created_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  name TEXT NOT NULL,
  key_prefix TEXT NOT NULL,
  key_hash TEXT NOT NULL UNIQUE,
  allowed_models TEXT[],
  rpm_limit INTEGER,
  tpm_limit BIGINT,
  max_concurrency INTEGER,
  spend_limit_atoms BIGINT,
  spend_limit_window TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  expires_at TIMESTAMPTZ,
  last_used_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT api_keys_rpm_limit_check CHECK (rpm_limit IS NULL OR rpm_limit >= 1),
  CONSTRAINT api_keys_tpm_limit_check CHECK (tpm_limit IS NULL OR tpm_limit >= 1),
  CONSTRAINT api_keys_max_concurrency_check CHECK (max_concurrency IS NULL OR max_concurrency >= 1),
  CONSTRAINT api_keys_spend_limit_atoms_check CHECK (spend_limit_atoms IS NULL OR spend_limit_atoms >= 0),
  CONSTRAINT api_keys_spend_limit_window_check CHECK (
    spend_limit_window IS NULL OR spend_limit_window IN ('DAILY', 'MONTHLY', 'LIFETIME')
  ),
  CONSTRAINT api_keys_spend_limit_pair_check CHECK (
    spend_limit_atoms IS NULL OR spend_limit_window IS NOT NULL
  )
);

CREATE INDEX api_keys_org_idx ON public.api_keys (organization_id);
CREATE INDEX api_keys_created_by_idx ON public.api_keys (created_by_user_id);

CREATE TABLE public.platform_settings (
  key TEXT PRIMARY KEY,
  value JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

INSERT INTO public.platform_settings (key, value) VALUES
  ('default_settlement_currency', '"USD"'::jsonb),
  ('points_per_usd', '1000'::jsonb),
  ('signup_bonus_usd_atoms', '0'::jsonb),
  ('signup_bonus_points_atoms', '0'::jsonb),
  ('referral_rate_bps', '0'::jsonb),
  ('global_min_balance_usd_atoms', '0'::jsonb),
  ('global_min_balance_points_atoms', '0'::jsonb),
  ('usage_rollup_watermark', '{"last_commit_xid":"0","last_id":"00000000-0000-0000-0000-000000000000"}'::jsonb)
ON CONFLICT (key) DO NOTHING;

CREATE TABLE public.admin_audit_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  actor_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  action TEXT NOT NULL,
  target_type TEXT NOT NULL,
  target_id TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  ip TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE INDEX admin_audit_logs_created_idx ON public.admin_audit_logs (created_at DESC);
CREATE INDEX admin_audit_logs_target_idx ON public.admin_audit_logs (target_type, target_id);
CREATE INDEX admin_audit_logs_actor_idx ON public.admin_audit_logs (actor_user_id);

CREATE TABLE public.channels (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL UNIQUE,
  provider_preset TEXT NOT NULL,
  base_url TEXT NOT NULL,
  routing_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  cost_multiplier_bps INTEGER NOT NULL DEFAULT 10000,
  soft_budget_usd_atoms BIGINT,
  soft_budget_window TEXT,
  priority INTEGER NOT NULL DEFAULT 100,
  weight INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT true,
  auto_disabled_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channels_routing_policy_check CHECK (jsonb_typeof(routing_policy) = 'object'),
  CONSTRAINT channels_cost_multiplier_bps_check CHECK (cost_multiplier_bps > 0),
  CONSTRAINT channels_soft_budget_atoms_check CHECK (soft_budget_usd_atoms IS NULL OR soft_budget_usd_atoms >= 0),
  CONSTRAINT channels_soft_budget_window_check CHECK (
    soft_budget_window IS NULL OR soft_budget_window IN ('DAILY', 'MONTHLY')
  ),
  CONSTRAINT channels_soft_budget_pair_check CHECK (
    soft_budget_usd_atoms IS NULL OR soft_budget_window IS NOT NULL
  ),
  CONSTRAINT channels_weight_check CHECK (weight >= 0)
);

CREATE TABLE public.channel_keys (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  label TEXT NOT NULL,
  encrypted_secret TEXT NOT NULL,
  secret_hint TEXT NOT NULL,
  weight INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT true,
  cooldown_until TIMESTAMPTZ,
  consecutive_failures INTEGER NOT NULL DEFAULT 0,
  last_error_code TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channel_keys_weight_check CHECK (weight >= 0),
  CONSTRAINT channel_keys_consecutive_failures_check CHECK (consecutive_failures >= 0)
);

CREATE INDEX channel_keys_channel_idx ON public.channel_keys (channel_id);

CREATE TABLE public.models (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  public_id TEXT NOT NULL UNIQUE,
  display_name TEXT NOT NULL,
  provider_family TEXT NOT NULL,
  capabilities TEXT[] NOT NULL DEFAULT '{}'::text[],
  context_window INTEGER NOT NULL DEFAULT 128000,
  max_output_tokens INTEGER NOT NULL DEFAULT 8192,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT models_context_window_check CHECK (context_window > 0),
  CONSTRAINT models_max_output_tokens_check CHECK (max_output_tokens > 0)
);

CREATE TABLE public.model_routes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  upstream_model_id TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 100,
  weight INTEGER NOT NULL DEFAULT 100,
  enabled BOOLEAN NOT NULL DEFAULT true,
  CONSTRAINT model_routes_weight_check CHECK (weight >= 0),
  CONSTRAINT model_routes_model_channel_uidx UNIQUE (model_id, channel_id)
);

CREATE INDEX model_routes_channel_idx ON public.model_routes (channel_id);

CREATE TABLE public.pricing_catalog (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID NOT NULL REFERENCES public.models(id) ON DELETE CASCADE,
  version INTEGER NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  supplier_rates_usd JSONB NOT NULL,
  customer_rates_usd JSONB NOT NULL,
  customer_rates_points JSONB,
  source TEXT NOT NULL DEFAULT 'MANUAL',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pricing_catalog_version_check CHECK (version >= 1),
  CONSTRAINT pricing_catalog_supplier_rates_check CHECK (jsonb_typeof(supplier_rates_usd) = 'object'),
  CONSTRAINT pricing_catalog_customer_rates_usd_check CHECK (jsonb_typeof(customer_rates_usd) = 'object'),
  CONSTRAINT pricing_catalog_customer_rates_points_check CHECK (
    customer_rates_points IS NULL OR jsonb_typeof(customer_rates_points) = 'object'
  ),
  CONSTRAINT pricing_catalog_source_check CHECK (source IN ('MANUAL', 'SYNC')),
  CONSTRAINT pricing_catalog_model_version_uidx UNIQUE (model_id, version)
);

CREATE INDEX pricing_catalog_model_effective_idx ON public.pricing_catalog (model_id, effective_from DESC);

CREATE TABLE public.plans (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  currency TEXT NOT NULL,
  billing_cycle TEXT NOT NULL,
  price_fiat_cents INTEGER NOT NULL,
  price_fiat_currency TEXT NOT NULL,
  allowance_atoms BIGINT NOT NULL,
  reset_interval TEXT NOT NULL,
  stripe_price_id TEXT,
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT plans_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT plans_billing_cycle_check CHECK (billing_cycle IN ('MONTHLY', 'YEARLY')),
  CONSTRAINT plans_price_fiat_cents_check CHECK (price_fiat_cents >= 0),
  CONSTRAINT plans_price_fiat_currency_check CHECK (price_fiat_currency IN ('USD', 'CNY')),
  CONSTRAINT plans_allowance_atoms_check CHECK (allowance_atoms > 0),
  CONSTRAINT plans_reset_interval_check CHECK (reset_interval IN ('DAILY', 'MONTHLY'))
);

CREATE TABLE public.subscriptions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  plan_id UUID NOT NULL REFERENCES public.plans(id) ON DELETE RESTRICT,
  currency TEXT NOT NULL,
  status TEXT NOT NULL,
  allowance_atoms BIGINT NOT NULL,
  remaining_atoms BIGINT NOT NULL,
  period_start TIMESTAMPTZ NOT NULL,
  period_end TIMESTAMPTZ NOT NULL,
  next_allowance_reset_at TIMESTAMPTZ NOT NULL,
  external_subscription_id TEXT UNIQUE,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT subscriptions_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT subscriptions_status_check CHECK (status IN ('ACTIVE', 'PAST_DUE', 'CANCELLED', 'EXPIRED')),
  CONSTRAINT subscriptions_allowance_atoms_check CHECK (allowance_atoms > 0),
  CONSTRAINT subscriptions_remaining_bounds_check CHECK (
    remaining_atoms >= 0 AND remaining_atoms <= allowance_atoms
  ),
  CONSTRAINT subscriptions_period_check CHECK (period_end > period_start)
);

CREATE UNIQUE INDEX subscriptions_org_active_uidx
  ON public.subscriptions (organization_id)
  WHERE status = 'ACTIVE';
CREATE INDEX subscriptions_reset_idx
  ON public.subscriptions (next_allowance_reset_at)
  WHERE status = 'ACTIVE';
CREATE INDEX subscriptions_expiry_idx
  ON public.subscriptions (period_end)
  WHERE status = 'ACTIVE';

CREATE TABLE public.wallets (
  organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  currency TEXT NOT NULL,
  cash_atoms BIGINT NOT NULL DEFAULT 0,
  balance_version BIGINT NOT NULL DEFAULT 0,
  frozen_debt BOOLEAN NOT NULL GENERATED ALWAYS AS (cash_atoms < 0) STORED,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallets_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT wallets_balance_version_check CHECK (balance_version >= 0)
);

CREATE TABLE public.wallet_grants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  currency TEXT NOT NULL,
  source TEXT NOT NULL,
  initial_atoms BIGINT NOT NULL,
  remaining_atoms BIGINT NOT NULL,
  expires_at TIMESTAMPTZ,
  expired_at TIMESTAMPTZ,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_grants_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT wallet_grants_source_check CHECK (
    source IN ('SIGNUP_BONUS', 'TOPUP_BONUS', 'REDEEM_CODE', 'REFERRAL_REWARD', 'ADMIN_GRANT')
  ),
  CONSTRAINT wallet_grants_initial_atoms_check CHECK (initial_atoms > 0),
  CONSTRAINT wallet_grants_remaining_bounds_check CHECK (
    remaining_atoms >= 0 AND remaining_atoms <= initial_atoms
  )
);

CREATE INDEX wallet_grants_org_active_idx
  ON public.wallet_grants (organization_id, expires_at ASC NULLS LAST, created_at ASC)
  WHERE remaining_atoms > 0;
CREATE INDEX wallet_grants_expiry_idx
  ON public.wallet_grants (expires_at)
  WHERE remaining_atoms > 0 AND expires_at IS NOT NULL;

CREATE TABLE public.wallet_transactions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  idempotency_key TEXT NOT NULL UNIQUE,
  kind TEXT NOT NULL,
  currency TEXT NOT NULL,
  sub_delta_atoms BIGINT NOT NULL DEFAULT 0,
  grant_delta_atoms BIGINT NOT NULL DEFAULT 0,
  cash_delta_atoms BIGINT NOT NULL DEFAULT 0,
  grant_breakdown JSONB NOT NULL DEFAULT '[]'::jsonb,
  subscription_id UUID REFERENCES public.subscriptions(id) ON DELETE RESTRICT,
  reference_type TEXT,
  reference_id TEXT,
  balance_version BIGINT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT wallet_transactions_kind_check CHECK (
    kind IN (
      'TOPUP',
      'USAGE_BATCH',
      'CHARGE_REFUND',
      'REFUND',
      'CHARGEBACK',
      'GRANT_CREDIT',
      'GRANT_EXPIRE',
      'SUBSCRIPTION_GRANT',
      'SUBSCRIPTION_RESET',
      'SUBSCRIPTION_EXPIRE',
      'REDEEM',
      'REFERRAL_REWARD',
      'REFERRAL_CLAWBACK',
      'ADMIN_ADJUST'
    )
  ),
  CONSTRAINT wallet_transactions_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT wallet_transactions_grant_breakdown_check CHECK (jsonb_typeof(grant_breakdown) = 'array'),
  CONSTRAINT wallet_transactions_balance_version_check CHECK (balance_version >= 0)
);

CREATE INDEX wallet_transactions_org_created_idx
  ON public.wallet_transactions (organization_id, created_at DESC);
CREATE INDEX wallet_transactions_subscription_idx
  ON public.wallet_transactions (subscription_id)
  WHERE subscription_id IS NOT NULL;
CREATE INDEX wallet_transactions_currency_kind_idx
  ON public.wallet_transactions (currency, kind);

CREATE TABLE public.api_key_spend_buckets (
  api_key_id UUID NOT NULL REFERENCES public.api_keys(id) ON DELETE CASCADE,
  window_key TEXT NOT NULL,
  currency TEXT NOT NULL,
  spent_atoms BIGINT NOT NULL DEFAULT 0,
  spend_version BIGINT NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (api_key_id, window_key),
  CONSTRAINT api_key_spend_buckets_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT api_key_spend_buckets_spent_atoms_check CHECK (spent_atoms >= 0),
  CONSTRAINT api_key_spend_buckets_spend_version_check CHECK (spend_version >= 0)
);

CREATE TABLE public.usage_charges (
  id UUID NOT NULL,
  request_id UUID NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  commit_xid XID8 NOT NULL DEFAULT pg_current_xact_id(),
  organization_id UUID NOT NULL,
  api_key_id UUID,
  model_id UUID NOT NULL,
  channel_id UUID,
  channel_key_id UUID,
  operation TEXT NOT NULL,
  status TEXT NOT NULL,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  cache_write_5m_tokens BIGINT NOT NULL DEFAULT 0,
  cache_write_1h_tokens BIGINT NOT NULL DEFAULT 0,
  reasoning_tokens BIGINT NOT NULL DEFAULT 0,
  media_units BIGINT NOT NULL DEFAULT 0,
  customer_currency TEXT NOT NULL,
  customer_cost_atoms BIGINT NOT NULL DEFAULT 0,
  sub_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  grant_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  cash_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  refunded_atoms BIGINT NOT NULL DEFAULT 0,
  supplier_cost_usd_atoms BIGINT NOT NULL DEFAULT 0,
  fx_rate_snapshot NUMERIC(20, 6),
  latency_ms INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  error_code TEXT,
  CONSTRAINT usage_charges_status_check CHECK (status IN ('SETTLED', 'ERROR')),
  CONSTRAINT usage_charges_input_tokens_check CHECK (input_tokens >= 0),
  CONSTRAINT usage_charges_output_tokens_check CHECK (output_tokens >= 0),
  CONSTRAINT usage_charges_cache_read_tokens_check CHECK (cache_read_tokens >= 0),
  CONSTRAINT usage_charges_cache_write_5m_tokens_check CHECK (cache_write_5m_tokens >= 0),
  CONSTRAINT usage_charges_cache_write_1h_tokens_check CHECK (cache_write_1h_tokens >= 0),
  CONSTRAINT usage_charges_reasoning_tokens_check CHECK (reasoning_tokens >= 0),
  CONSTRAINT usage_charges_media_units_check CHECK (media_units >= 0),
  CONSTRAINT usage_charges_currency_check CHECK (customer_currency IN ('USD', 'POINTS')),
  CONSTRAINT usage_charges_customer_cost_check CHECK (customer_cost_atoms >= 0),
  CONSTRAINT usage_charges_sub_deducted_check CHECK (sub_deducted_atoms >= 0),
  CONSTRAINT usage_charges_grant_deducted_check CHECK (grant_deducted_atoms >= 0),
  CONSTRAINT usage_charges_cash_deducted_check CHECK (cash_deducted_atoms >= 0),
  CONSTRAINT usage_charges_cost_decomposition_check CHECK (
    customer_cost_atoms = sub_deducted_atoms + grant_deducted_atoms + cash_deducted_atoms
  ),
  CONSTRAINT usage_charges_refunded_bounds_check CHECK (
    refunded_atoms >= 0 AND refunded_atoms <= customer_cost_atoms
  ),
  CONSTRAINT usage_charges_supplier_cost_check CHECK (supplier_cost_usd_atoms >= 0),
  CONSTRAINT usage_charges_latency_ms_check CHECK (latency_ms >= 0),
  CONSTRAINT usage_charges_ttft_ms_check CHECK (ttft_ms IS NULL OR ttft_ms >= 0)
) PARTITION BY RANGE (created_at);

CREATE OR REPLACE FUNCTION public.xid8_to_int8(p_xid xid8) RETURNS bigint
  LANGUAGE sql
  IMMUTABLE
  STRICT
  PARALLEL SAFE
  AS $$
    SELECT (p_xid::pg_catalog.text)::pg_catalog.int8;
  $$;

CREATE INDEX usage_charges_org_created_idx
  ON public.usage_charges USING btree (organization_id, created_at DESC);

CREATE INDEX usage_charges_commit_xid_brin_idx
  ON public.usage_charges USING brin (public.xid8_to_int8(commit_xid))
  WITH (pages_per_range = 16, autosummarize = on);

CREATE TABLE public.usage_charges_archived_months (
  month_start DATE NOT NULL,
  currency TEXT NOT NULL,
  month_end TIMESTAMPTZ NOT NULL,
  charge_rows BIGINT NOT NULL,
  total_customer_cost_atoms BIGINT NOT NULL DEFAULT 0,
  total_sub_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  total_grant_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  total_cash_deducted_atoms BIGINT NOT NULL DEFAULT 0,
  total_refunded_atoms BIGINT NOT NULL DEFAULT 0,
  total_supplier_cost_usd_atoms BIGINT NOT NULL DEFAULT 0,
  manifest_sha256 TEXT NOT NULL,
  dropped_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (month_start, currency),
  CONSTRAINT usage_charges_archived_months_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT usage_charges_archived_months_month_start_check CHECK (
    month_start = date_trunc('month', month_start::timestamp)::date
  ),
  CONSTRAINT usage_charges_archived_months_month_end_check CHECK (
    month_end = ((month_start + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC'
  ),
  CONSTRAINT usage_charges_archived_months_rows_check CHECK (charge_rows >= 0),
  CONSTRAINT usage_charges_archived_months_cost_check CHECK (
    total_customer_cost_atoms >= 0
    AND total_sub_deducted_atoms >= 0
    AND total_grant_deducted_atoms >= 0
    AND total_cash_deducted_atoms >= 0
    AND total_customer_cost_atoms = total_sub_deducted_atoms + total_grant_deducted_atoms + total_cash_deducted_atoms
  ),
  CONSTRAINT usage_charges_archived_months_refunded_check CHECK (
    total_refunded_atoms >= 0 AND total_refunded_atoms <= total_customer_cost_atoms
  ),
  CONSTRAINT usage_charges_archived_months_supplier_cost_check CHECK (total_supplier_cost_usd_atoms >= 0),
  CONSTRAINT usage_charges_archived_months_sha256_check CHECK (
    char_length(manifest_sha256) = 64 AND ltrim(manifest_sha256, '0123456789abcdef') = ''
  )
);

CREATE INDEX usage_charges_archived_months_end_idx
  ON public.usage_charges_archived_months (month_end DESC);

CREATE TABLE public.usage_daily_rollups (
  day DATE NOT NULL,
  organization_id UUID NOT NULL,
  api_key_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid,
  model_id UUID NOT NULL,
  channel_id UUID NOT NULL DEFAULT '00000000-0000-0000-0000-000000000000'::uuid,
  customer_currency TEXT NOT NULL,
  request_count BIGINT NOT NULL DEFAULT 0,
  error_count BIGINT NOT NULL DEFAULT 0,
  input_tokens BIGINT NOT NULL DEFAULT 0,
  output_tokens BIGINT NOT NULL DEFAULT 0,
  cache_read_tokens BIGINT NOT NULL DEFAULT 0,
  reasoning_tokens BIGINT NOT NULL DEFAULT 0,
  customer_cost_atoms BIGINT NOT NULL DEFAULT 0,
  refunded_atoms BIGINT NOT NULL DEFAULT 0,
  supplier_cost_usd_atoms BIGINT NOT NULL DEFAULT 0,
  PRIMARY KEY (day, organization_id, api_key_id, model_id, channel_id),
  CONSTRAINT usage_daily_rollups_currency_check CHECK (customer_currency IN ('USD', 'POINTS')),
  CONSTRAINT usage_daily_rollups_request_count_check CHECK (request_count >= 0),
  CONSTRAINT usage_daily_rollups_error_count_check CHECK (error_count >= 0),
  CONSTRAINT usage_daily_rollups_input_tokens_check CHECK (input_tokens >= 0),
  CONSTRAINT usage_daily_rollups_output_tokens_check CHECK (output_tokens >= 0),
  CONSTRAINT usage_daily_rollups_cache_read_tokens_check CHECK (cache_read_tokens >= 0),
  CONSTRAINT usage_daily_rollups_reasoning_tokens_check CHECK (reasoning_tokens >= 0),
  CONSTRAINT usage_daily_rollups_customer_cost_check CHECK (customer_cost_atoms >= 0),
  CONSTRAINT usage_daily_rollups_refunded_atoms_check CHECK (refunded_atoms >= 0),
  CONSTRAINT usage_daily_rollups_supplier_cost_check CHECK (supplier_cost_usd_atoms >= 0)
);

CREATE INDEX usage_daily_rollups_channel_day_idx
  ON public.usage_daily_rollups (channel_id, day);
CREATE INDEX usage_daily_rollups_org_day_idx
  ON public.usage_daily_rollups (organization_id, day DESC);

CREATE TABLE public.payment_orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  kind TEXT NOT NULL,
  plan_id UUID REFERENCES public.plans(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL,
  external_id TEXT,
  fiat_currency TEXT NOT NULL,
  fiat_amount_cents INTEGER NOT NULL,
  credit_currency TEXT NOT NULL,
  credit_atoms BIGINT NOT NULL,
  bonus_atoms BIGINT NOT NULL DEFAULT 0,
  refunded_fiat_cents INTEGER NOT NULL DEFAULT 0,
  refunded_credit_atoms BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'PENDING',
  checkout_url TEXT,
  paid_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_orders_kind_check CHECK (kind IN ('TOPUP', 'SUBSCRIPTION')),
  CONSTRAINT payment_orders_subscription_plan_check CHECK (kind <> 'SUBSCRIPTION' OR plan_id IS NOT NULL),
  CONSTRAINT payment_orders_provider_check CHECK (provider IN ('stripe', 'alipay', 'wechat', 'epay')),
  CONSTRAINT payment_orders_fiat_currency_check CHECK (fiat_currency IN ('USD', 'CNY')),
  CONSTRAINT payment_orders_fiat_amount_check CHECK (fiat_amount_cents > 0),
  CONSTRAINT payment_orders_credit_currency_check CHECK (credit_currency IN ('USD', 'POINTS')),
  CONSTRAINT payment_orders_credit_atoms_check CHECK (credit_atoms >= 0),
  CONSTRAINT payment_orders_bonus_atoms_check CHECK (bonus_atoms >= 0),
  CONSTRAINT payment_orders_refunded_fiat_check CHECK (
    refunded_fiat_cents >= 0 AND refunded_fiat_cents <= fiat_amount_cents
  ),
  CONSTRAINT payment_orders_refunded_credit_check CHECK (
    refunded_credit_atoms >= 0 AND refunded_credit_atoms <= credit_atoms
  ),
  CONSTRAINT payment_orders_status_check CHECK (
    status IN ('PENDING', 'PAID', 'PARTIALLY_REFUNDED', 'REFUNDED', 'CHARGEBACK', 'FAILED', 'EXPIRED')
  )
);

CREATE UNIQUE INDEX payment_orders_provider_external_uidx
  ON public.payment_orders (provider, external_id)
  WHERE external_id IS NOT NULL;
CREATE INDEX payment_orders_org_created_idx
  ON public.payment_orders (organization_id, created_at DESC);

CREATE TABLE public.payment_refunds (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  payment_order_id UUID NOT NULL REFERENCES public.payment_orders(id) ON DELETE RESTRICT,
  provider TEXT NOT NULL,
  external_refund_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  fiat_cents INTEGER NOT NULL,
  credit_atoms BIGINT NOT NULL,
  bonus_clawback_atoms BIGINT NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT payment_refunds_provider_check CHECK (provider IN ('stripe', 'alipay', 'wechat', 'epay')),
  CONSTRAINT payment_refunds_kind_check CHECK (kind IN ('REFUND', 'CHARGEBACK')),
  CONSTRAINT payment_refunds_fiat_cents_check CHECK (fiat_cents > 0),
  CONSTRAINT payment_refunds_credit_atoms_check CHECK (credit_atoms >= 0),
  CONSTRAINT payment_refunds_bonus_clawback_check CHECK (bonus_clawback_atoms >= 0),
  CONSTRAINT payment_refunds_status_check CHECK (status IN ('PENDING', 'SUCCEEDED', 'FAILED')),
  CONSTRAINT payment_refunds_provider_external_uidx UNIQUE (provider, external_refund_id)
);

CREATE INDEX payment_refunds_order_idx ON public.payment_refunds (payment_order_id);

CREATE TABLE public.invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  payment_order_id UUID NOT NULL UNIQUE REFERENCES public.payment_orders(id) ON DELETE RESTRICT,
  invoice_number TEXT NOT NULL UNIQUE,
  currency TEXT NOT NULL,
  amount_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'ISSUED',
  billing_profile JSONB NOT NULL DEFAULT '{}'::jsonb,
  external_pdf_url TEXT,
  issued_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT invoices_currency_check CHECK (currency IN ('USD', 'CNY')),
  CONSTRAINT invoices_amount_cents_check CHECK (amount_cents >= 0),
  CONSTRAINT invoices_status_check CHECK (status IN ('ISSUED', 'VOID')),
  CONSTRAINT invoices_billing_profile_check CHECK (jsonb_typeof(billing_profile) = 'object')
);

CREATE INDEX invoices_org_issued_idx ON public.invoices (organization_id, issued_at DESC);

CREATE TABLE public.redeem_codes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  code_hash TEXT NOT NULL UNIQUE,
  code_prefix TEXT NOT NULL,
  currency TEXT NOT NULL,
  grant_atoms BIGINT NOT NULL,
  expires_at TIMESTAMPTZ,
  max_uses INTEGER NOT NULL DEFAULT 1,
  used_count INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT redeem_codes_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT redeem_codes_grant_atoms_check CHECK (grant_atoms > 0),
  CONSTRAINT redeem_codes_max_uses_check CHECK (max_uses >= 1),
  CONSTRAINT redeem_codes_used_count_check CHECK (used_count >= 0 AND used_count <= max_uses)
);

CREATE TABLE public.redeem_code_claims (
  code_id UUID NOT NULL REFERENCES public.redeem_codes(id) ON DELETE RESTRICT,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  wallet_grant_id UUID NOT NULL REFERENCES public.wallet_grants(id) ON DELETE RESTRICT,
  claimed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (code_id, organization_id)
);

CREATE INDEX redeem_code_claims_org_idx ON public.redeem_code_claims (organization_id);

CREATE TABLE public.referral_rewards (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  referrer_org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  referee_org_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  trigger_type TEXT NOT NULL,
  trigger_id TEXT NOT NULL,
  currency TEXT NOT NULL,
  reward_atoms BIGINT NOT NULL,
  clawed_back_atoms BIGINT NOT NULL DEFAULT 0,
  wallet_grant_id UUID NOT NULL REFERENCES public.wallet_grants(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT referral_rewards_trigger_type_check CHECK (trigger_type IN ('FIRST_TOPUP', 'TOPUP', 'USAGE')),
  CONSTRAINT referral_rewards_currency_check CHECK (currency IN ('USD', 'POINTS')),
  CONSTRAINT referral_rewards_reward_atoms_check CHECK (reward_atoms > 0),
  CONSTRAINT referral_rewards_clawed_back_check CHECK (
    clawed_back_atoms >= 0 AND clawed_back_atoms <= reward_atoms
  ),
  CONSTRAINT referral_rewards_not_self_check CHECK (referrer_org_id <> referee_org_id),
  CONSTRAINT referral_rewards_trigger_uidx UNIQUE (trigger_type, trigger_id)
);

CREATE INDEX referral_rewards_referrer_created_idx
  ON public.referral_rewards (referrer_org_id, created_at DESC);
CREATE INDEX referral_rewards_referee_idx
  ON public.referral_rewards (referee_org_id);

CREATE OR REPLACE FUNCTION public.prepare_usage_charges_month(p_month date) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_part text;
  v_first timestamptz;
  v_next timestamptz;
  v_archived_end timestamptz;
BEGIN
  IF p_month IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date THEN
    RAISE EXCEPTION 'prepare_usage_charges_month requires the first day of a UTC month'
      USING ERRCODE = 'P0422';
  END IF;

  v_part := 'usage_charges_' || to_char(p_month, 'YYYYMM');
  v_first := p_month::timestamp AT TIME ZONE 'UTC';
  v_next := ((p_month + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = to_regclass('public.' || v_part)
      AND inhparent = 'public.usage_charges'::regclass
  ) THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(88421009);

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = to_regclass('public.' || v_part)
      AND inhparent = 'public.usage_charges'::regclass
  ) THEN
    RETURN false;
  END IF;

  SELECT max(month_end) INTO v_archived_end FROM public.usage_charges_archived_months;
  IF v_archived_end IS NOT NULL AND v_first < v_archived_end THEN
    RAISE EXCEPTION 'Cannot prepare usage_charges month % earlier than archived boundary %',
      to_char(p_month, 'YYYY-MM'), v_archived_end
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I (LIKE public.usage_charges INCLUDING DEFAULTS INCLUDING CONSTRAINTS, CONSTRAINT %I PRIMARY KEY (id))',
    v_part,
    v_part || '_pkey'
  );
  EXECUTE format(
    'CREATE UNIQUE INDEX IF NOT EXISTS %I ON public.%I USING btree (request_id)',
    v_part || '_request_id_key',
    v_part
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS %I ON public.%I USING btree (organization_id, created_at DESC)',
    v_part || '_org_created_idx',
    v_part
  );
  EXECUTE format(
    'CREATE INDEX IF NOT EXISTS %I ON public.%I USING brin (public.xid8_to_int8(commit_xid)) WITH (pages_per_range = 16, autosummarize = on)',
    v_part || '_commit_xid_brin_idx',
    v_part
  );
  EXECUTE format(
    'ALTER TABLE public.usage_charges ATTACH PARTITION public.%I FOR VALUES FROM (%L) TO (%L)',
    v_part,
    v_first,
    v_next
  );
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_usage_charges_uniqueness() RETURNS trigger
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_min_created_at timestamptz;
  v_min_month_date date;
  v_max_month_date date;
  v_count bigint;
  v_req_ids uuid[];
  v_ids uuid[];
  v_cur_month date;
  v_cur_start timestamptz;
  v_cur_month_num integer;
  v_prev_month_num integer;
  v_min_month timestamptz;
  v_next_month timestamptz;
  v_archived_end timestamptz;
  v_isolation text;
  v_dup_kind smallint := 0;
BEGIN
  SELECT
    min(n.created_at),
    date_trunc('month', min(n.created_at) AT TIME ZONE 'UTC')::date,
    date_trunc('month', max(n.created_at) AT TIME ZONE 'UTC')::date,
    count(*),
    array_agg(n.request_id),
    array_agg(n.id),
    date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date,
    current_setting('transaction_isolation'),
    (SELECT max(m.month_end) FROM public.usage_charges_archived_months m)
  INTO
    v_min_created_at,
    v_min_month_date,
    v_max_month_date,
    v_count,
    v_req_ids,
    v_ids,
    v_cur_month,
    v_isolation,
    v_archived_end
  FROM new_charges n;

  IF v_count = 0 THEN
    RETURN NULL;
  END IF;

  IF TG_OP = 'UPDATE' THEN
    IF NOT EXISTS (
      SELECT id, request_id, created_at FROM new_charges
      EXCEPT ALL
      SELECT id, request_id, created_at FROM old_charges
    ) THEN
      RETURN NULL;
    END IF;
  END IF;

  IF v_isolation <> 'read committed' THEN
    RAISE EXCEPTION 'usage_charges mutations require read committed isolation'
      USING ERRCODE = '25001';
  END IF;

  IF v_archived_end IS NOT NULL AND v_min_created_at < v_archived_end THEN
    RAISE EXCEPTION 'Cannot write usage_charges before archived month boundary %', v_archived_end
      USING ERRCODE = 'P0409';
  END IF;

  v_min_month := v_min_month_date::timestamp AT TIME ZONE 'UTC';
  v_next_month := ((v_min_month_date + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';

  IF TG_OP = 'INSERT' AND v_min_month_date = v_max_month_date AND v_min_month_date = v_cur_month THEN
    v_cur_start := v_cur_month::timestamp AT TIME ZONE 'UTC';
    v_cur_month_num := (EXTRACT(YEAR FROM v_cur_month)::integer * 100) + EXTRACT(MONTH FROM v_cur_month)::integer;
    PERFORM pg_advisory_xact_lock_shared(88421008, 0);
    PERFORM pg_advisory_xact_lock_shared(88421008, v_cur_month_num);
    IF date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date <> v_cur_month THEN
      RAISE EXCEPTION 'usage_charges crossed UTC month boundary during uniqueness check'
        USING ERRCODE = '40001';
    END IF;
    IF clock_timestamp() < v_cur_start + INTERVAL '15 minutes' THEN
      v_prev_month_num := (EXTRACT(YEAR FROM (v_cur_month - INTERVAL '1 month')::date)::integer * 100)
        + EXTRACT(MONTH FROM (v_cur_month - INTERVAL '1 month')::date)::integer;
      IF EXISTS (
        SELECT 1
        FROM pg_catalog.pg_locks l
        WHERE l.locktype = 'advisory'
          AND l.database = (SELECT d.oid FROM pg_catalog.pg_database d WHERE d.datname = current_database())
          AND l.classid = 88421008
          AND l.objid = v_prev_month_num
          AND l.objsubid = 2
          AND l.mode = 'ShareLock'
          AND l.pid <> pg_backend_pid()
      ) THEN
        PERFORM pg_advisory_xact_lock(88421008, v_prev_month_num);
      END IF;
    END IF;
  ELSE
    PERFORM pg_advisory_xact_lock(88421008, 0);
  END IF;

  IF TG_OP = 'INSERT' AND v_min_month_date = v_max_month_date THEN
    SELECT
      CASE
        WHEN EXISTS (
          SELECT 1
          FROM public.usage_charges c
          WHERE c.created_at < v_min_month AND c.request_id = ANY(v_req_ids)
        ) OR EXISTS (
          SELECT 1
          FROM public.usage_charges c
          WHERE c.created_at >= v_next_month AND c.request_id = ANY(v_req_ids)
        ) THEN 1
        WHEN EXISTS (
          SELECT 1
          FROM public.usage_charges c
          WHERE c.created_at < v_min_month AND c.id = ANY(v_ids)
        ) OR EXISTS (
          SELECT 1
          FROM public.usage_charges c
          WHERE c.created_at >= v_next_month AND c.id = ANY(v_ids)
        ) THEN 2
        ELSE 0
      END
    INTO v_dup_kind;
  ELSE
    SELECT
      CASE
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY request_id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.usage_charges c ON c.request_id = n.request_id
          WHERE c.created_at <> n.created_at OR c.id <> n.id
        ) THEN 1
        WHEN (v_count > 1 AND EXISTS (
          SELECT 1 FROM new_charges GROUP BY id HAVING count(*) > 1
        )) OR EXISTS (
          SELECT 1
          FROM new_charges n
          JOIN public.usage_charges c ON c.id = n.id
          WHERE c.created_at <> n.created_at OR c.request_id <> n.request_id
        ) THEN 2
        ELSE 0
      END
    INTO v_dup_kind;
  END IF;

  IF v_dup_kind = 1 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "usage_charges_request_id_key"'
      USING ERRCODE = '23505', CONSTRAINT = 'usage_charges_request_id_key';
  END IF;

  IF v_dup_kind = 2 THEN
    RAISE EXCEPTION 'duplicate key value violates unique constraint "usage_charges_pkey"'
      USING ERRCODE = '23505', CONSTRAINT = 'usage_charges_pkey';
  END IF;

  RETURN NULL;
END;
$$;

CREATE TRIGGER usage_charges_global_uniqueness_ins
  AFTER INSERT ON public.usage_charges
  REFERENCING NEW TABLE AS new_charges
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_usage_charges_uniqueness();

CREATE TRIGGER usage_charges_global_uniqueness_upd
  AFTER UPDATE ON public.usage_charges
  REFERENCING OLD TABLE AS old_charges NEW TABLE AS new_charges
  FOR EACH STATEMENT
  EXECUTE FUNCTION public.enforce_usage_charges_uniqueness();

CREATE OR REPLACE FUNCTION public.drop_archived_usage_charges_month(
  p_month date,
  p_expected_database text,
  p_exported_at timestamp with time zone,
  p_manifest_sha256 text,
  p_currency_aggregates jsonb
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_next_month_date date;
  v_part text;
  v_part_oid regclass;
  v_month_end timestamptz;
  v_grace_cutoff timestamptz;
  v_bad_expected boolean := false;
  v_agg_mismatch boolean := false;
  v_rollup_drift boolean := false;
  v_live_aggregates jsonb := '[]'::jsonb;
  v_total_rows bigint := 0;
BEGIN
  IF p_month IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date THEN
    RAISE EXCEPTION 'Archive drop requires the first day of a UTC month'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_month >= v_cur_month THEN
    RAISE EXCEPTION 'Only strictly past UTC months may be dropped from usage_charges'
      USING ERRCODE = 'P0422';
  END IF;

  v_next_month_date := (p_month + INTERVAL '1 month')::date;
  v_month_end := v_next_month_date::timestamp AT TIME ZONE 'UTC';
  v_grace_cutoff := v_month_end + INTERVAL '60 seconds';

  IF clock_timestamp() < v_grace_cutoff THEN
    RAISE EXCEPTION 'UTC month % is still within the 60-second post-close settlement grace window',
      to_char(p_month, 'YYYY-MM')
      USING ERRCODE = 'P0422';
  END IF;

  IF p_expected_database IS NULL OR p_expected_database <> current_database() THEN
    RAISE EXCEPTION 'Archive manifest database % does not match current database %',
      p_expected_database, current_database()
      USING ERRCODE = 'P0409';
  END IF;

  IF p_exported_at IS NULL OR p_exported_at < v_month_end OR p_exported_at < v_grace_cutoff THEN
    RAISE EXCEPTION 'Archive manifest was exported before the UTC month closed cleanly'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_manifest_sha256 IS NULL
    OR char_length(p_manifest_sha256) <> 64
    OR ltrim(p_manifest_sha256, '0123456789abcdef') <> ''
  THEN
    RAISE EXCEPTION 'Invalid archive manifest SHA-256 digest'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_currency_aggregates IS NULL OR jsonb_typeof(p_currency_aggregates) <> 'array' THEN
    RAISE EXCEPTION 'Archive drop requires a JSON array of per-currency aggregates'
      USING ERRCODE = 'P0422';
  END IF;

  SELECT (
    EXISTS (
      SELECT 1
      FROM jsonb_to_recordset(p_currency_aggregates) AS x(currency text)
      WHERE x.currency IS NULL OR x.currency NOT IN ('USD', 'POINTS')
    )
    OR (
      SELECT count(*) <> count(DISTINCT x.currency)
      FROM jsonb_to_recordset(p_currency_aggregates) AS x(currency text)
    )
  ) INTO v_bad_expected;
  IF v_bad_expected THEN
    RAISE EXCEPTION 'Invalid or duplicate currencies in archive aggregates'
      USING ERRCODE = 'P0422';
  END IF;

  PERFORM pg_advisory_xact_lock(88421009);
  LOCK TABLE public.usage_charges IN ACCESS EXCLUSIVE MODE;

  v_part := 'usage_charges_' || to_char(p_month, 'YYYYMM');
  v_part_oid := to_regclass('public.' || v_part);
  IF v_part_oid IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = v_part_oid
      AND inhparent = 'public.usage_charges'::regclass
  ) THEN
    RETURN jsonb_build_object(
      'dropped', false,
      'partition', v_part,
      'month', to_char(p_month, 'YYYY-MM'),
      'reason', 'partition_not_attached'
    );
  END IF;

  EXECUTE format(
    'WITH live_agg AS (
       SELECT
         customer_currency AS currency,
         count(*)::bigint AS charge_rows,
         coalesce(sum(customer_cost_atoms), 0)::bigint AS total_customer_cost_atoms,
         coalesce(sum(sub_deducted_atoms), 0)::bigint AS total_sub_deducted_atoms,
         coalesce(sum(grant_deducted_atoms), 0)::bigint AS total_grant_deducted_atoms,
         coalesce(sum(cash_deducted_atoms), 0)::bigint AS total_cash_deducted_atoms,
         coalesce(sum(refunded_atoms), 0)::bigint AS total_refunded_atoms,
         coalesce(sum(supplier_cost_usd_atoms), 0)::bigint AS total_supplier_cost_usd_atoms
       FROM public.%I
       GROUP BY customer_currency
     ), expected_agg AS (
       SELECT
         x.currency,
         x.charge_rows,
         x.total_customer_cost_atoms,
         x.total_sub_deducted_atoms,
         x.total_grant_deducted_atoms,
         x.total_cash_deducted_atoms,
         x.total_refunded_atoms,
         x.total_supplier_cost_usd_atoms
       FROM jsonb_to_recordset($1) AS x(
         currency text,
         charge_rows bigint,
         total_customer_cost_atoms bigint,
         total_sub_deducted_atoms bigint,
         total_grant_deducted_atoms bigint,
         total_cash_deducted_atoms bigint,
         total_refunded_atoms bigint,
         total_supplier_cost_usd_atoms bigint
       )
     )
     SELECT
       EXISTS (
         SELECT 1
         FROM live_agg l
         FULL OUTER JOIN expected_agg e ON l.currency = e.currency
         WHERE l.currency IS NULL
            OR e.currency IS NULL
            OR l.charge_rows IS DISTINCT FROM e.charge_rows
            OR l.total_customer_cost_atoms IS DISTINCT FROM e.total_customer_cost_atoms
            OR l.total_sub_deducted_atoms IS DISTINCT FROM e.total_sub_deducted_atoms
            OR l.total_grant_deducted_atoms IS DISTINCT FROM e.total_grant_deducted_atoms
            OR l.total_cash_deducted_atoms IS DISTINCT FROM e.total_cash_deducted_atoms
            OR l.total_refunded_atoms IS DISTINCT FROM e.total_refunded_atoms
            OR l.total_supplier_cost_usd_atoms IS DISTINCT FROM e.total_supplier_cost_usd_atoms
       ),
       coalesce(
         (
           SELECT jsonb_agg(
             jsonb_build_object(
               ''currency'', l.currency,
               ''charge_rows'', l.charge_rows,
               ''total_customer_cost_atoms'', l.total_customer_cost_atoms::text,
               ''total_sub_deducted_atoms'', l.total_sub_deducted_atoms::text,
               ''total_grant_deducted_atoms'', l.total_grant_deducted_atoms::text,
               ''total_cash_deducted_atoms'', l.total_cash_deducted_atoms::text,
               ''total_refunded_atoms'', l.total_refunded_atoms::text,
               ''total_supplier_cost_usd_atoms'', l.total_supplier_cost_usd_atoms::text
             )
             ORDER BY l.currency
           )
           FROM live_agg l
         ),
         ''[]''::jsonb
       ),
       coalesce((SELECT sum(l.charge_rows)::bigint FROM live_agg l), 0)',
    v_part
  ) INTO v_agg_mismatch, v_live_aggregates, v_total_rows USING p_currency_aggregates;

  IF v_agg_mismatch THEN
    RAISE EXCEPTION 'Archive manifest aggregates do not match live partition %', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'WITH live_rollup AS (
       SELECT
         (created_at AT TIME ZONE ''UTC'')::date AS day,
         organization_id,
         coalesce(api_key_id, ''00000000-0000-0000-0000-000000000000''::uuid) AS api_key_id,
         model_id,
         coalesce(channel_id, ''00000000-0000-0000-0000-000000000000''::uuid) AS channel_id,
         customer_currency,
         count(*)::bigint AS request_count,
         count(*) FILTER (WHERE status = ''ERROR'')::bigint AS error_count,
         coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
         coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
         coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
         coalesce(sum(reasoning_tokens), 0)::bigint AS reasoning_tokens,
         coalesce(sum(customer_cost_atoms), 0)::bigint AS customer_cost_atoms,
         coalesce(sum(refunded_atoms), 0)::bigint AS refunded_atoms,
         coalesce(sum(supplier_cost_usd_atoms), 0)::bigint AS supplier_cost_usd_atoms
       FROM public.%I
       GROUP BY 1, 2, 3, 4, 5, 6
     ), stored_rollup AS (
       SELECT
         day,
         organization_id,
         api_key_id,
         model_id,
         channel_id,
         customer_currency,
         request_count,
         error_count,
         input_tokens,
         output_tokens,
         cache_read_tokens,
         reasoning_tokens,
         customer_cost_atoms,
         refunded_atoms,
         supplier_cost_usd_atoms
       FROM public.usage_daily_rollups
       WHERE day >= $1 AND day < $2
     )
     SELECT EXISTS (
       SELECT 1
       FROM live_rollup l
       FULL OUTER JOIN stored_rollup s
         ON l.day = s.day
        AND l.organization_id = s.organization_id
        AND l.api_key_id = s.api_key_id
        AND l.model_id = s.model_id
        AND l.channel_id = s.channel_id
        AND l.customer_currency = s.customer_currency
       WHERE l.day IS NULL
          OR s.day IS NULL
          OR l.request_count <> s.request_count
          OR l.error_count <> s.error_count
          OR l.input_tokens <> s.input_tokens
          OR l.output_tokens <> s.output_tokens
          OR l.cache_read_tokens <> s.cache_read_tokens
          OR l.reasoning_tokens <> s.reasoning_tokens
          OR l.customer_cost_atoms <> s.customer_cost_atoms
          OR l.refunded_atoms <> s.refunded_atoms
          OR l.supplier_cost_usd_atoms <> s.supplier_cost_usd_atoms
     )',
    v_part
  ) INTO v_rollup_drift USING p_month, v_next_month_date;

  IF v_rollup_drift THEN
    RAISE EXCEPTION 'Cannot drop % while usage_daily_rollups has drift against live partition', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format('ALTER TABLE public.usage_charges DETACH PARTITION public.%I', v_part);
  EXECUTE format('DROP TABLE public.%I', v_part);

  IF jsonb_array_length(v_live_aggregates) = 0 THEN
    INSERT INTO public.usage_charges_archived_months (
      month_start,
      currency,
      month_end,
      charge_rows,
      total_customer_cost_atoms,
      total_sub_deducted_atoms,
      total_grant_deducted_atoms,
      total_cash_deducted_atoms,
      total_refunded_atoms,
      total_supplier_cost_usd_atoms,
      manifest_sha256
    ) VALUES (
      p_month,
      'USD',
      v_month_end,
      0,
      0,
      0,
      0,
      0,
      0,
      0,
      p_manifest_sha256
    );
  ELSE
    INSERT INTO public.usage_charges_archived_months (
      month_start,
      currency,
      month_end,
      charge_rows,
      total_customer_cost_atoms,
      total_sub_deducted_atoms,
      total_grant_deducted_atoms,
      total_cash_deducted_atoms,
      total_refunded_atoms,
      total_supplier_cost_usd_atoms,
      manifest_sha256
    )
    SELECT
      p_month,
      x.currency,
      v_month_end,
      x.charge_rows,
      x.total_customer_cost_atoms,
      x.total_sub_deducted_atoms,
      x.total_grant_deducted_atoms,
      x.total_cash_deducted_atoms,
      x.total_refunded_atoms,
      x.total_supplier_cost_usd_atoms,
      p_manifest_sha256
    FROM jsonb_to_recordset(v_live_aggregates) AS x(
      currency text,
      charge_rows bigint,
      total_customer_cost_atoms bigint,
      total_sub_deducted_atoms bigint,
      total_grant_deducted_atoms bigint,
      total_cash_deducted_atoms bigint,
      total_refunded_atoms bigint,
      total_supplier_cost_usd_atoms bigint
    );
  END IF;

  RETURN jsonb_build_object(
    'dropped', true,
    'partition', v_part,
    'month', to_char(p_month, 'YYYY-MM'),
    'charge_rows', v_total_rows,
    'currencies', v_live_aggregates
  );
END;
$$;

DO $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_offset integer;
BEGIN
  FOR v_offset IN 0..3 LOOP
    PERFORM public.prepare_usage_charges_month((v_cur_month + make_interval(months => v_offset))::date);
  END LOOP;
END;
$$;
