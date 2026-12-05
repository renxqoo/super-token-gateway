ALTER TABLE public.wallet_lots
    DROP CONSTRAINT wallet_lots_enterprise_scope_check,
    ADD CONSTRAINT wallet_lots_enterprise_scope_check CHECK (
        (enterprise_allocation_id IS NULL) = (enterprise_source_lot_id IS NULL)
    );
