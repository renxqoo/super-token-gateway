CREATE TABLE public.point_order_checkouts (
  order_id uuid PRIMARY KEY REFERENCES public.point_orders(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('stripe', 'nowpayments')),
  method text NOT NULL,
  provider_checkout_id text UNIQUE,
  pay_currency text NOT NULL,
  pay_amount text,
  pay_address text,
  checkout_url text,
  fee_minor bigint NOT NULL DEFAULT 0 CHECK (fee_minor >= 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'WAITING', 'CONFIRMING', 'CONFIRMED', 'COMPLETED', 'PARTIALLY_PAID', 'FAILED', 'EXPIRED')),
  expires_at timestamptz,
  raw_meta jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_point_order_checkouts_provider_status
  ON public.point_order_checkouts (provider, status, created_at DESC);

CREATE TABLE public.invoice_requests (
  id uuid PRIMARY KEY,
  org_id uuid NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  point_order_id uuid REFERENCES public.point_orders(id) ON DELETE SET NULL,
  legal_name text NOT NULL,
  tax_id text NOT NULL DEFAULT '',
  billing_email text NOT NULL DEFAULT '',
  address_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  amount_minor bigint NOT NULL CHECK (amount_minor > 0),
  currency text NOT NULL,
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'ISSUED', 'REJECTED')),
  invoice_number text,
  pdf_url text,
  rejection_reason text,
  idempotency_key text NOT NULL,
  decided_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (org_id, idempotency_key)
);

CREATE INDEX idx_invoice_requests_org_created
  ON public.invoice_requests (org_id, created_at DESC);

CREATE INDEX idx_invoice_requests_status
  ON public.invoice_requests (status, created_at DESC);
