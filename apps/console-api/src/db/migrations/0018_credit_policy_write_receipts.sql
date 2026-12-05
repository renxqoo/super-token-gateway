ALTER TABLE public.billing_account_credit_policies
  ADD COLUMN gateway_write jsonb,
  ADD COLUMN enterprise_reset_pending boolean NOT NULL DEFAULT false;

INSERT INTO public.billing_account_credit_policies (billing_account_id, enterprise_reset_pending)
SELECT billing_account_id, true FROM public.enterprise_legacy_migrations
ON CONFLICT (billing_account_id) DO UPDATE SET
  credit_limit_mode = 'INHERIT', custom_credit_limit_atoms = NULL,
  enterprise_reset_pending = true, sync_status = 'PENDING',
  desired_revision = billing_account_credit_policies.desired_revision + 1;
