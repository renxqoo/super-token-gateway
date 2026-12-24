ALTER TABLE public.price_versions
  ADD COLUMN IF NOT EXISTS effective_to TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS cancelled_at TIMESTAMPTZ;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'price_versions_effective_window_check'
  ) THEN
    ALTER TABLE public.price_versions
      ADD CONSTRAINT price_versions_effective_window_check
      CHECK (effective_to IS NULL OR effective_to >= effective_from);
  END IF;
END $$;

DROP INDEX IF EXISTS public.price_versions_lookup_idx;
CREATE INDEX IF NOT EXISTS price_versions_active_lookup_idx
  ON public.price_versions (model_id, operation, side, currency, effective_from DESC, version DESC)
  WHERE cancelled_at IS NULL;
