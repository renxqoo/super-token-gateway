ALTER TABLE public.api_keys
  ADD COLUMN IF NOT EXISTS disabled_by_admin boolean NOT NULL DEFAULT false;

ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS allow_member_key_creation boolean NOT NULL DEFAULT true;

ALTER TABLE public.wallet_transactions
  ADD COLUMN IF NOT EXISTS batch_count integer NOT NULL DEFAULT 1,
  ADD COLUMN IF NOT EXISTS batch_request_ids text[] NOT NULL DEFAULT '{}'::text[];

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'wallet_transactions_batch_count_check'
  ) THEN
    ALTER TABLE public.wallet_transactions
      ADD CONSTRAINT wallet_transactions_batch_count_check CHECK (batch_count >= 1);
  END IF;
END $$;
