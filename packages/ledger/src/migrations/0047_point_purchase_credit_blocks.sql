CREATE TABLE public.point_purchase_credit_blocks (
  wallet_id uuid NOT NULL REFERENCES public.wallets(id),
  external_ref text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (wallet_id, external_ref)
);
