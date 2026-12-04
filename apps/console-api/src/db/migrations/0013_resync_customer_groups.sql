UPDATE public.billing_accounts
SET desired_revision = desired_revision + 1,
    sync_status = 'PENDING',
    updated_at = now()
WHERE gateway_synced;
