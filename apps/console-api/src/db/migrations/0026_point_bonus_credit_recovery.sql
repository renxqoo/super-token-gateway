ALTER TABLE public.point_orders
  ADD COLUMN bonus_credit_attempt_ids uuid[] NOT NULL DEFAULT '{}',
  ADD CONSTRAINT point_orders_bonus_credit_retry_check CHECK (
    cardinality(bonus_credit_attempt_ids) = 0 OR (
      paid_at IS NOT NULL AND bonus_points_atoms > 0 AND bonus_lot_id IS NULL
      AND next_credit_attempt_at IS NOT NULL
    )
  );

CREATE INDEX point_orders_pending_bonus_credit ON public.point_orders (next_credit_attempt_at, id)
  WHERE cardinality(bonus_credit_attempt_ids) > 0;
