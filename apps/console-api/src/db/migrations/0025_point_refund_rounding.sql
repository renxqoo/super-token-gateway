ALTER TABLE public.point_refunds
  DROP CONSTRAINT point_refunds_points_atoms_check,
  ADD CONSTRAINT point_refunds_points_atoms_check CHECK (points_atoms >= 0),
  ADD COLUMN bonus_debit_limit_atoms numeric(38,0);

UPDATE public.point_refunds r
SET bonus_debit_limit_atoms = coalesce(
  r.bonus_points_atoms,
  div(o.bonus_points_atoms * r.refund_minor + o.payment_minor - 1, o.payment_minor)
)
FROM public.point_orders o
WHERE o.id = r.order_id;

ALTER TABLE public.point_refunds
  ALTER COLUMN bonus_debit_limit_atoms SET NOT NULL,
  ADD CONSTRAINT point_refunds_bonus_debit_limit_check CHECK (
    bonus_debit_limit_atoms >= 0 AND bonus_points_atoms <= bonus_debit_limit_atoms
  );
