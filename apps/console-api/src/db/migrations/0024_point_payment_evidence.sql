ALTER TABLE public.point_orders
  DROP CONSTRAINT point_orders_check5,
  ADD COLUMN bonus_expires_at timestamptz;

UPDATE public.point_orders
SET bonus_expires_at = date_trunc('milliseconds', paid_at) + bonus_valid_days * interval '24 hours',
    paid_at = (payment_receipt->>'paid_at')::timestamptz
WHERE payment_receipt IS NOT NULL;

ALTER TABLE public.point_orders
  ADD CONSTRAINT point_orders_paid_at_in_quote CHECK (
    paid_at IS NULL OR paid_at BETWEEN date_trunc('milliseconds', created_at) AND date_trunc('milliseconds', expires_at)
  ),
  ADD CONSTRAINT point_orders_paid_at_matches_receipt CHECK (
    paid_at IS NOT DISTINCT FROM (payment_receipt->>'paid_at')::timestamptz
  ),
  ADD CONSTRAINT point_orders_bonus_expiry_present CHECK (
    (bonus_expires_at IS NOT NULL) = (paid_at IS NOT NULL AND bonus_valid_days IS NOT NULL)
  );

ALTER TABLE public.point_payment_exceptions
  ADD COLUMN minor_digits smallint CHECK (minor_digits BETWEEN 0 AND 4);

UPDATE public.point_payment_exceptions e
SET minor_digits = o.payment_minor_digits
FROM public.point_orders o
WHERE e.order_id = o.id AND e.receipt->>'payment_currency' = o.payment_currency;
