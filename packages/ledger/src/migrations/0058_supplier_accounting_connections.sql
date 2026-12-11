CREATE TABLE public.supplier_accounting_connection_versions (
  id text NOT NULL CHECK (id ~ '^[a-z0-9][a-z0-9_-]{0,63}$'),
  revision integer NOT NULL CHECK (revision > 0),
  account_id uuid NOT NULL REFERENCES public.upstream_accounts(id),
  channel_id uuid NOT NULL REFERENCES public.channels(id),
  active boolean NOT NULL,
  settings jsonb NOT NULL CHECK (jsonb_typeof(settings) = 'object'),
  actor text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id, revision)
);

CREATE VIEW public.supplier_accounting_current AS
SELECT version.* FROM (
  SELECT DISTINCT ON (id) * FROM public.supplier_accounting_connection_versions
  ORDER BY id, revision DESC
) version
JOIN public.channels channel ON channel.id = version.channel_id AND channel.account_id = version.account_id;

INSERT INTO public.supplier_accounting_connection_versions (id, revision, account_id, channel_id, active, settings, actor)
SELECT id::text, 1, account_id, id, true, jsonb_build_object('balance', adapter_config->'balance_query'), 'legacy-balance-cutover'
FROM public.channels WHERE adapter_config ? 'balance_query';

UPDATE public.channels SET adapter_config = adapter_config - 'balance_query' WHERE adapter_config ? 'balance_query';

CREATE TABLE public.supplier_receipt_inbox (
  source text NOT NULL,
  evidence_ref text NOT NULL,
  revision integer NOT NULL,
  account_id uuid NOT NULL,
  channel_id uuid NOT NULL,
  currency text NOT NULL,
  provider_request_id text NOT NULL,
  supplier_cost_atoms numeric(38, 0) CHECK (supplier_cost_atoms >= 0),
  status text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'MATCHED', 'REVIEW')),
  received_at timestamptz NOT NULL DEFAULT now(),
  next_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (source, evidence_ref),
  FOREIGN KEY (source, revision) REFERENCES public.supplier_accounting_connection_versions(id, revision)
);

CREATE INDEX supplier_receipt_inbox_pending_idx
ON public.supplier_receipt_inbox(next_at) WHERE status = 'PENDING';

CREATE INDEX supplier_receipt_inbox_notification_idx
ON public.supplier_receipt_inbox(account_id, channel_id, currency, provider_request_id)
WHERE status = 'PENDING' AND supplier_cost_atoms IS NULL;
