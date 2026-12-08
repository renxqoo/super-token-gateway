CREATE TABLE public.point_refund_capacity (
  wallet_id uuid NOT NULL REFERENCES public.wallets(id),
  external_ref text NOT NULL,
  atoms numeric(38,0) NOT NULL CHECK (atoms > 0),
  PRIMARY KEY (wallet_id, external_ref)
);
