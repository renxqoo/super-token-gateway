ALTER TABLE public.point_orders
  ADD COLUMN amount_mode text CHECK (amount_mode IN ('FIXED', 'CUSTOM'));
