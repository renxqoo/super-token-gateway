ALTER TABLE public.currencies
  ADD COLUMN minor_digits smallint NOT NULL DEFAULT 2 CHECK (minor_digits BETWEEN 0 AND 4);
ALTER TABLE public.currencies ALTER COLUMN minor_digits DROP DEFAULT;

CREATE TABLE public.point_packages (
  id uuid PRIMARY KEY,
  name text NOT NULL,
  payment_currency text NOT NULL REFERENCES public.currencies(code),
  amount_mode text NOT NULL CHECK (amount_mode IN ('FIXED', 'CUSTOM')),
  payment_minor bigint CHECK (payment_minor BETWEEN 1 AND 1000000000000),
  min_payment_minor bigint CHECK (min_payment_minor BETWEEN 1 AND 1000000000000),
  max_payment_minor bigint CHECK (max_payment_minor BETWEEN 1 AND 1000000000000),
  bonus_points_atoms numeric(38,0) NOT NULL DEFAULT 0 CHECK (bonus_points_atoms >= 0),
  bonus_valid_days integer CHECK (bonus_valid_days BETWEEN 1 AND 3650),
  enabled boolean NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (bonus_valid_days IS NULL OR bonus_points_atoms > 0),
  CHECK (
    (amount_mode = 'FIXED' AND payment_minor IS NOT NULL
      AND min_payment_minor IS NULL AND max_payment_minor IS NULL)
    OR (amount_mode = 'CUSTOM' AND payment_minor IS NULL
      AND min_payment_minor IS NOT NULL AND max_payment_minor IS NOT NULL
      AND min_payment_minor <= max_payment_minor
      AND bonus_points_atoms = 0 AND bonus_valid_days IS NULL)
  )
);

CREATE UNIQUE INDEX point_packages_one_custom_per_currency ON public.point_packages (payment_currency)
  WHERE amount_mode = 'CUSTOM' AND enabled;

CREATE TABLE public.point_orders (
  id uuid PRIMARY KEY,
  billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id),
  package_id uuid NOT NULL REFERENCES public.point_packages(id),
  package_name text NOT NULL,
  payment_currency text NOT NULL CHECK (payment_currency ~ '^[A-Z]{3,8}$'),
  payment_minor_digits smallint NOT NULL CHECK (payment_minor_digits BETWEEN 0 AND 4),
  payment_minor bigint NOT NULL CHECK (payment_minor BETWEEN 1 AND 1000000000000),
  points_atoms numeric(38,0) NOT NULL CHECK (points_atoms > 0),
  bonus_points_atoms numeric(38,0) NOT NULL CHECK (bonus_points_atoms >= 0),
  bonus_valid_days integer CHECK (bonus_valid_days BETWEEN 1 AND 3650),
  anchor_fx_id uuid NOT NULL,
  anchor_numerator numeric(38,0) NOT NULL CHECK (anchor_numerator > 0),
  anchor_denominator numeric(38,0) NOT NULL CHECK (anchor_denominator > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  expires_at timestamptz NOT NULL DEFAULT now() + interval '15 minutes',
  payment_ref text UNIQUE,
  payment_receipt jsonb,
  paid_at timestamptz,
  lot_id uuid UNIQUE,
  bonus_lot_id uuid UNIQUE,
  bonus_credit_error text,
  credited_at timestamptz,
  credit_hold_reason text,
  uncredited_refund jsonb,
  settlement jsonb,
  next_credit_attempt_at timestamptz,
  CHECK ((payment_ref IS NULL) = (paid_at IS NULL)),
  CHECK ((payment_ref IS NULL) = (payment_receipt IS NULL)),
  CHECK ((lot_id IS NULL) = (credited_at IS NULL)),
  CHECK (bonus_lot_id IS NULL OR lot_id IS NOT NULL),
  CHECK (bonus_credit_error IS NULL OR (lot_id IS NOT NULL AND bonus_lot_id IS NULL)),
  CHECK (paid_at IS NULL OR (paid_at >= created_at AND paid_at <= expires_at)),
  CHECK (credited_at IS NULL OR payment_ref IS NOT NULL),
  CHECK (settlement IS NULL OR payment_ref IS NOT NULL),
  CHECK (credit_hold_reason IS NULL OR (credited_at IS NULL AND payment_ref IS NOT NULL)),
  CHECK (uncredited_refund IS NULL OR credit_hold_reason IS NOT NULL)
);

CREATE INDEX point_orders_account_page ON public.point_orders (billing_account_id, created_at DESC, id);
CREATE INDEX point_orders_created_page ON public.point_orders (created_at DESC, id);
CREATE INDEX point_orders_paid ON public.point_orders (paid_at, id) WHERE paid_at IS NOT NULL;
CREATE INDEX point_orders_uncredited_refund ON public.point_orders (id) WHERE uncredited_refund IS NOT NULL;
CREATE INDEX point_orders_pending_credit ON public.point_orders (next_credit_attempt_at, paid_at, id)
  WHERE paid_at IS NOT NULL AND credited_at IS NULL AND credit_hold_reason IS NULL;

CREATE TABLE public.point_refunds (
  id uuid PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.point_orders(id),
  refund_minor bigint NOT NULL CHECK (refund_minor BETWEEN 1 AND 1000000000000),
  points_atoms numeric(38,0) NOT NULL CHECK (points_atoms > 0),
  bonus_points_atoms numeric(38,0) CHECK (bonus_points_atoms >= 0),
  state text NOT NULL CHECK (state IN ('DEBITING', 'READY', 'REFUNDED', 'RESTORING', 'CANCELED', 'REJECTED')),
  provider_ref text UNIQUE,
  provider_result jsonb,
  next_retry_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK ((provider_ref IS NOT NULL) = (state IN ('REFUNDED', 'RESTORING', 'CANCELED'))),
  CHECK ((provider_ref IS NULL) = (provider_result IS NULL)),
  CHECK (state IN ('DEBITING', 'REJECTED') OR bonus_points_atoms IS NOT NULL)
);

CREATE INDEX point_refunds_order ON public.point_refunds (order_id);
CREATE UNIQUE INDEX point_refunds_one_in_progress ON public.point_refunds (order_id)
  WHERE state IN ('DEBITING', 'READY', 'RESTORING');
CREATE INDEX point_refunds_retry ON public.point_refunds (next_retry_at, id)
  WHERE state IN ('DEBITING', 'RESTORING');
CREATE INDEX point_refunds_ready ON public.point_refunds (created_at, id) WHERE state = 'READY';

CREATE TABLE public.point_payment_exceptions (
  payment_ref text PRIMARY KEY,
  order_id uuid NOT NULL REFERENCES public.point_orders(id),
  receipt jsonb NOT NULL,
  reason text NOT NULL CHECK (
    reason IN ('payment_amount_mismatch', 'payment_outside_quote_window', 'payment_duplicate')
  ),
  refund_receipt jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX point_payment_exceptions_order ON public.point_payment_exceptions (order_id);
