ALTER TABLE public.billing_reconciliation_receipts
  ADD COLUMN identity_conflict boolean NOT NULL DEFAULT false,
  ADD CONSTRAINT billing_reconciliation_receipts_conflict_state_check
    CHECK (NOT identity_conflict OR state IN ('REVIEW', 'DISMISSED')),
  DROP CONSTRAINT billing_reconciliation_receip_account_id_provider_request_i_key,
  DROP CONSTRAINT billing_reconciliation_receipts_account_id_evidence_ref_key;

CREATE UNIQUE INDEX billing_reconciliation_receipts_provider_claim_idx
  ON public.billing_reconciliation_receipts (account_id, provider_request_id)
  WHERE NOT identity_conflict;

CREATE UNIQUE INDEX billing_reconciliation_receipts_evidence_claim_idx
  ON public.billing_reconciliation_receipts (account_id, evidence_ref)
  WHERE NOT identity_conflict;
