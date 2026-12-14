ALTER TABLE public.ledger_entries
  DROP CONSTRAINT ledger_entries_kind_check,
  ADD CONSTRAINT ledger_entries_kind_check CHECK (kind IN (
    'CREDIT', 'SETTLE', 'RELEASE', 'REFUND', 'ADJUST', 'EXPIRE', 'DEBT_COLLECT',
    'MODERATION_ABSORB', 'SUPPLIER_RECHARGE', 'SUPPLIER_COST', 'SUPPLIER_ADJUST', 'TRANSFER'
  ));

ALTER TABLE public.wallet_lots
  ADD COLUMN transfer_origin_lot_id uuid REFERENCES public.wallet_lots(id);

CREATE INDEX wallet_lots_transfer_origin_idx ON public.wallet_lots(transfer_origin_lot_id)
  WHERE transfer_origin_lot_id IS NOT NULL;

CREATE TABLE public.wallet_transfers (
  id uuid PRIMARY KEY,
  external_ref uuid NOT NULL UNIQUE,
  actor_id uuid NOT NULL,
  source_user_id uuid NOT NULL,
  target_user_id uuid NOT NULL,
  source_account_id uuid NOT NULL REFERENCES public.billing_accounts(id),
  target_account_id uuid NOT NULL REFERENCES public.billing_accounts(id),
  currency text NOT NULL,
  amount_atoms numeric(38,0) NOT NULL CHECK (amount_atoms > 0),
  source_before_atoms numeric(38,0) NOT NULL CHECK (source_before_atoms >= amount_atoms),
  target_before_atoms numeric(38,0) NOT NULL CHECK (target_before_atoms >= 0),
  reason text NOT NULL CHECK (length(trim(reason)) BETWEEN 1 AND 500),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK (source_account_id <> target_account_id)
);

CREATE INDEX wallet_transfers_time_idx ON public.wallet_transfers(created_at DESC, id DESC);
CREATE TRIGGER immutable_wallet_transfers BEFORE UPDATE OR DELETE ON public.wallet_transfers
  FOR EACH ROW EXECUTE FUNCTION public.immutable_record();
