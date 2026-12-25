CREATE INDEX IF NOT EXISTS usage_charges_created_at_brin_idx
  ON public.usage_charges USING brin (created_at)
  WITH (pages_per_range = 32, autosummarize = on);

ALTER TABLE public.wallet_transactions
  SET (autovacuum_vacuum_scale_factor = 0.05, autovacuum_vacuum_threshold = 200);
