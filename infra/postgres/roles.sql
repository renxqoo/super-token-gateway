\set ON_ERROR_STOP on
BEGIN;

DO $$
DECLARE
  role_name TEXT;
BEGIN
  IF to_regclass('public.schema_migrations') IS NULL
     OR to_regclass('public.usage_charges') IS NULL THEN
    RAISE EXCEPTION 'Apply v6 baseline migration before applying roles.sql';
  END IF;

  FOREACH role_name IN ARRAY ARRAY['stg_gateway', 'stg_worker', 'stg_console'] LOOP
    IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = role_name) THEN
      EXECUTE format('CREATE ROLE %I NOLOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS', role_name);
    ELSIF EXISTS (
      SELECT 1 FROM pg_roles WHERE rolname = role_name AND
        (rolcanlogin OR rolsuper OR rolcreatedb OR rolcreaterole OR rolreplication OR rolbypassrls)
    ) OR EXISTS (SELECT 1 FROM pg_auth_members WHERE member = to_regrole(role_name)::oid) THEN
      RAISE EXCEPTION 'unsafe preexisting capability role %', role_name;
    END IF;
  END LOOP;

  EXECUTE format('REVOKE ALL ON DATABASE %I FROM PUBLIC', current_database());
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO stg_gateway, stg_worker, stg_console', current_database());
END;
$$;

REVOKE ALL ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO stg_gateway, stg_worker, stg_console;
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM PUBLIC, stg_gateway, stg_worker, stg_console;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM PUBLIC, stg_gateway, stg_worker, stg_console;
REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC, stg_gateway, stg_worker, stg_console;

GRANT SELECT ON public.schema_migrations TO stg_gateway, stg_worker, stg_console;
GRANT EXECUTE ON FUNCTION public.xid8_to_int8(xid8) TO stg_gateway, stg_worker, stg_console;

GRANT SELECT ON
  public.organizations,
  public.api_keys,
  public.platform_settings,
  public.channels,
  public.channel_keys,
  public.models,
  public.model_routes,
  public.rate_limit_overrides,
  public.pricing_catalog,
  public.wallets,
  public.wallet_grants,
  public.subscriptions,
  public.wallet_transactions,
  public.api_key_spend_buckets,
  public.usage_charges
  TO stg_gateway;
GRANT UPDATE (cash_atoms, balance_version, updated_at) ON public.wallets TO stg_gateway;
GRANT UPDATE (remaining_atoms) ON public.wallet_grants TO stg_gateway;
GRANT UPDATE (remaining_atoms, updated_at) ON public.subscriptions TO stg_gateway;
GRANT INSERT ON public.wallet_transactions, public.usage_charges TO stg_gateway;
GRANT INSERT, UPDATE (spent_atoms, spend_version, updated_at) ON public.api_key_spend_buckets TO stg_gateway;

GRANT SELECT ON
  public.plans,
  public.models,
  public.pricing_catalog,
  public.channels,
  public.channel_keys,
  public.platform_settings,
  public.subscriptions,
  public.wallets,
  public.wallet_grants,
  public.wallet_transactions,
  public.api_key_spend_buckets,
  public.usage_charges,
  public.usage_charges_archived_months,
  public.usage_daily_rollups
  TO stg_worker;
GRANT INSERT ON public.admin_audit_logs, public.pricing_catalog, public.wallet_transactions TO stg_worker;
GRANT INSERT, UPDATE (value, updated_at) ON public.platform_settings TO stg_worker;
GRANT UPDATE (id) ON public.models TO stg_worker;
GRANT UPDATE (enabled, auto_disabled_reason) ON public.channels TO stg_worker;
GRANT UPDATE (cooldown_until, consecutive_failures, last_error_code) ON public.channel_keys TO stg_worker;
GRANT INSERT, UPDATE (status, allowance_atoms, remaining_atoms, period_start, period_end, next_allowance_reset_at, updated_at)
  ON public.subscriptions TO stg_worker;
GRANT UPDATE (cash_atoms, balance_version, updated_at) ON public.wallets TO stg_worker;
GRANT UPDATE (remaining_atoms, expired_at) ON public.wallet_grants TO stg_worker;
GRANT INSERT, UPDATE ON public.usage_daily_rollups TO stg_worker;
GRANT EXECUTE ON FUNCTION public.prepare_usage_charges_month(date) TO stg_worker;

GRANT SELECT ON public.api_key_spend_buckets, public.usage_charges_archived_months TO stg_console;
GRANT SELECT, INSERT ON
  public.oauth_accounts,
  public.admin_audit_logs,
  public.pricing_catalog,
  public.wallet_transactions,
  public.redeem_code_claims
  TO stg_console;
GRANT SELECT, INSERT, DELETE ON public.sessions TO stg_console;
GRANT SELECT, INSERT, UPDATE ON
  public.users,
  public.organizations,
  public.api_keys,
  public.platform_settings,
  public.plans,
  public.subscriptions,
  public.wallets,
  public.wallet_grants,
  public.usage_daily_rollups,
  public.payment_orders,
  public.payment_refunds,
  public.invoices,
  public.redeem_codes,
  public.referral_rewards
  TO stg_console;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  public.org_members,
  public.org_invitations,
  public.enterprise_applications,
  public.channels,
  public.channel_keys,
  public.models,
  public.model_routes,
  public.rate_limit_overrides
  TO stg_console;
GRANT SELECT, UPDATE (refunded_atoms) ON public.usage_charges TO stg_console;

COMMIT;
