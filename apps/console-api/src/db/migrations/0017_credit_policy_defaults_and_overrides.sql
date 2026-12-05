CREATE TABLE public.platform_credit_default_policies (
  currency text PRIMARY KEY CHECK (currency ~ '^[A-Z]{3,8}$'),
  default_credit_limit_atoms numeric(38,0) NOT NULL DEFAULT 0 CHECK (default_credit_limit_atoms >= 0),
  default_wallet_policy text NOT NULL DEFAULT 'GIFT_FIRST'
    CHECK (default_wallet_policy IN ('GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY')),
  debt_policy text NOT NULL DEFAULT 'APPLY_AND_FREEZE'
    CHECK (debt_policy IN ('APPLY_AND_FREEZE', 'PIN_INDEBTED_AS_CUSTOM')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);

INSERT INTO public.platform_credit_default_policies (
  currency,
  default_credit_limit_atoms,
  default_wallet_policy,
  debt_policy,
  revision,
  updated_by,
  updated_at
)
SELECT
  'USD',
  d.default_credit_limit_atoms,
  d.default_wallet_policy,
  'APPLY_AND_FREEZE',
  1,
  d.updated_by,
  d.updated_at
FROM public.platform_credit_defaults d
WHERE d.id = 1
ON CONFLICT (currency) DO NOTHING;

INSERT INTO public.platform_credit_default_policies (
  currency,
  default_credit_limit_atoms,
  default_wallet_policy,
  debt_policy,
  revision
)
VALUES ('USD', 0, 'GIFT_FIRST', 'APPLY_AND_FREEZE', 1)
ON CONFLICT (currency) DO NOTHING;

INSERT INTO public.platform_credit_default_policies (
  currency,
  default_credit_limit_atoms,
  default_wallet_policy,
  debt_policy,
  revision,
  updated_by,
  updated_at
)
SELECT DISTINCT
  ba.currency,
  0,
  COALESCE(d.default_wallet_policy, 'GIFT_FIRST'),
  'APPLY_AND_FREEZE',
  1,
  d.updated_by,
  now()
FROM public.billing_accounts ba
LEFT JOIN public.platform_credit_defaults d ON d.id = 1
WHERE ba.currency <> 'USD'
ON CONFLICT (currency) DO NOTHING;

DROP TABLE public.platform_credit_defaults;

CREATE TABLE public.billing_account_credit_policies (
  billing_account_id uuid PRIMARY KEY REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  credit_limit_mode text NOT NULL DEFAULT 'INHERIT' CHECK (credit_limit_mode IN ('INHERIT', 'CUSTOM')),
  custom_credit_limit_atoms numeric(38,0),
  wallet_policy_mode text NOT NULL DEFAULT 'INHERIT' CHECK (wallet_policy_mode IN ('INHERIT', 'CUSTOM')),
  custom_wallet_policy text,
  desired_revision integer NOT NULL DEFAULT 1 CHECK (desired_revision >= 1),
  synced_revision integer NOT NULL DEFAULT 0 CHECK (synced_revision >= 0),
  applied_default_revision integer NOT NULL DEFAULT 0 CHECK (applied_default_revision >= 0),
  last_synced_gateway_version numeric(38,0)
    CHECK (last_synced_gateway_version IS NULL OR last_synced_gateway_version >= 0),
  sync_status text NOT NULL DEFAULT 'PENDING'
    CHECK (sync_status IN ('PENDING', 'SYNCED', 'FAILED', 'CONFLICT')),
  last_sync_error text,
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT billing_account_credit_policies_limit_consistency_check CHECK (
    (credit_limit_mode = 'INHERIT' AND custom_credit_limit_atoms IS NULL)
    OR (credit_limit_mode = 'CUSTOM' AND custom_credit_limit_atoms IS NOT NULL AND custom_credit_limit_atoms >= 0)
  ),
  CONSTRAINT billing_account_credit_policies_policy_consistency_check CHECK (
    (wallet_policy_mode = 'INHERIT' AND custom_wallet_policy IS NULL)
    OR (wallet_policy_mode = 'CUSTOM' AND custom_wallet_policy IN ('GIFT_FIRST', 'CASH_FIRST', 'EARLIEST_EXPIRY'))
  )
);

CREATE INDEX idx_bacp_pending_sync
  ON public.billing_account_credit_policies (sync_status, updated_at)
  WHERE sync_status IN ('PENDING', 'FAILED');

CREATE INDEX idx_bacp_inherit_default
  ON public.billing_account_credit_policies (applied_default_revision)
  WHERE credit_limit_mode = 'INHERIT' OR wallet_policy_mode = 'INHERIT';
