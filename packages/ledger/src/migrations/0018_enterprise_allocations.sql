CREATE TABLE public.enterprise_accounts (
    billing_account_id uuid PRIMARY KEY REFERENCES public.billing_accounts(id),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE public.enterprise_members (
    id uuid PRIMARY KEY,
    billing_account_id uuid NOT NULL REFERENCES public.enterprise_accounts(billing_account_id),
    user_id uuid NOT NULL,
    suspended boolean NOT NULL DEFAULT false,
    source_revision integer NOT NULL DEFAULT 1 CHECK (source_revision > 0),
    revoked_at timestamptz,
    UNIQUE (billing_account_id, id)
);

CREATE UNIQUE INDEX enterprise_members_active_user_idx
    ON public.enterprise_members (billing_account_id, user_id) WHERE revoked_at IS NULL;

CREATE TABLE public.enterprise_allocations (
    id uuid PRIMARY KEY,
    billing_account_id uuid NOT NULL,
    member_id uuid NOT NULL,
    actor_id uuid NOT NULL,
    wallet_id uuid NOT NULL REFERENCES public.wallets(id),
    amount_atoms numeric(38,0) NOT NULL CHECK (amount_atoms > 0),
    expires_at timestamptz,
    reason text NOT NULL,
    issued_order bigint GENERATED ALWAYS AS IDENTITY,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revoked_at timestamptz,
    revocation_id uuid UNIQUE,
    revoked_by uuid,
    revocation_reason text,
    FOREIGN KEY (billing_account_id, member_id)
        REFERENCES public.enterprise_members(billing_account_id, id)
);

CREATE INDEX enterprise_allocations_member_idx
    ON public.enterprise_allocations (billing_account_id, member_id, created_at DESC);

CREATE INDEX enterprise_allocations_expiry_idx
    ON public.enterprise_allocations (expires_at, wallet_id) WHERE revoked_at IS NULL;

ALTER TABLE public.api_keys ADD COLUMN enterprise_member_id uuid;
ALTER TABLE public.api_keys ADD CONSTRAINT api_keys_enterprise_member_fk
    FOREIGN KEY (billing_account_id, enterprise_member_id)
    REFERENCES public.enterprise_members(billing_account_id, id);

ALTER TABLE public.billing_holds ADD COLUMN enterprise_member_id uuid;

ALTER TABLE public.wallet_lots
    ADD COLUMN enterprise_allocation_id uuid REFERENCES public.enterprise_allocations(id),
    ADD COLUMN enterprise_source_lot_id uuid REFERENCES public.wallet_lots(id),
    ADD CONSTRAINT wallet_lots_enterprise_scope_check CHECK (
        (enterprise_allocation_id IS NULL) = (enterprise_source_lot_id IS NULL)
        AND (enterprise_allocation_id IS NULL OR (kind = 'CASH' AND expires_at IS NULL))
    );

ALTER TABLE public.wallet_lots DROP CONSTRAINT wallet_lots_issued_atoms_check;
ALTER TABLE public.wallet_lots ADD CONSTRAINT wallet_lots_issued_atoms_check
    CHECK (issued_atoms >= 0);

CREATE INDEX wallet_lots_enterprise_allocation_idx
    ON public.wallet_lots (enterprise_allocation_id) WHERE enterprise_allocation_id IS NOT NULL;

CREATE TABLE public.enterprise_settlement_overruns (
    request_id uuid PRIMARY KEY,
    billing_account_id uuid NOT NULL REFERENCES public.enterprise_accounts(billing_account_id),
    member_id uuid NOT NULL REFERENCES public.enterprise_members(id),
    currency text NOT NULL,
    authorized_atoms numeric(38,0) NOT NULL CHECK (authorized_atoms >= 0),
    actual_atoms numeric(38,0) NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    CHECK (actual_atoms > authorized_atoms)
);
