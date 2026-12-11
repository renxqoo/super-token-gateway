CREATE TABLE public.supplier_accounting_poll_status (
  source text NOT NULL,
  revision integer NOT NULL,
  cursor text,
  next_at timestamptz NOT NULL DEFAULT now(),
  status text NOT NULL DEFAULT 'READY' CHECK (status IN ('READY', 'OK', 'FAILED')),
  error_code text,
  attempted_at timestamptz,
  succeeded_at timestamptz,
  PRIMARY KEY (source, revision),
  FOREIGN KEY (source, revision)
    REFERENCES public.supplier_accounting_connection_versions(id, revision)
);

CREATE TABLE public.supplier_balance_observations (
  source text NOT NULL,
  revision integer NOT NULL,
  connection_revision bigint NOT NULL,
  amount text,
  unit text,
  observed_at timestamptz,
  attempted_at timestamptz NOT NULL DEFAULT now(),
  error_code text,
  PRIMARY KEY (source, revision),
  FOREIGN KEY (source, revision)
    REFERENCES public.supplier_accounting_connection_versions(id, revision),
  CHECK ((amount IS NULL AND unit IS NULL AND observed_at IS NULL)
      OR (amount IS NOT NULL AND unit IS NOT NULL AND observed_at IS NOT NULL))
);

CREATE INDEX billing_holds_supplier_receipt_identity_idx
  ON public.billing_holds USING gin (supplier_holds jsonb_path_ops)
  WHERE supplier_holds @? '$[*].provider_request_id';
