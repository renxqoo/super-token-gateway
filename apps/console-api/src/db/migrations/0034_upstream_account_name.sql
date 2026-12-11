LOCK TABLE public.upstream_accounts IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.upstream_accounts
    WHERE sync_status <> 'SYNCED' AND desired_revision > synced_revision
  ) THEN
    RAISE EXCEPTION 'Resolve unconfirmed upstream account writes before changing account names';
  END IF;
END
$$;

ALTER TABLE public.upstream_accounts DROP CONSTRAINT upstream_accounts_name_key;

UPDATE public.upstream_accounts
SET name = gateway_name
WHERE gateway_name IS NOT NULL;

ALTER TABLE public.upstream_accounts DROP COLUMN gateway_name;

ALTER TABLE public.upstream_accounts ADD COLUMN pending_name text;
