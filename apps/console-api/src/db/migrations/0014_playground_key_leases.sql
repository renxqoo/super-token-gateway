ALTER TABLE public.api_key_records
  ADD COLUMN playground_key_digest TEXT,
  ADD CONSTRAINT api_key_records_playground_digest_check CHECK (
    playground_key_digest IS NULL OR (
      playground_key_digest ~ '^[a-f0-9]{64}$' AND expires_at IS NOT NULL
    )
  );

CREATE INDEX api_key_records_playground_scope_idx
  ON public.api_key_records (billing_account_id, created_by, expires_at DESC)
  WHERE playground_key_digest IS NOT NULL;
