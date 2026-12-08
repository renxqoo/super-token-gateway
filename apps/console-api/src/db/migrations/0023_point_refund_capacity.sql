ALTER TABLE public.point_refunds
  ADD COLUMN finalize_pending boolean NOT NULL DEFAULT false CHECK (NOT finalize_pending OR state = 'REFUNDED');

CREATE INDEX point_refunds_finalize ON public.point_refunds (next_retry_at, id) WHERE finalize_pending;
