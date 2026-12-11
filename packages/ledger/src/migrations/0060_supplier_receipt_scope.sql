DROP INDEX public.billing_reconciliation_receipts_provider_claim_idx;
DROP INDEX public.billing_reconciliation_receipts_evidence_claim_idx;

CREATE UNIQUE INDEX billing_reconciliation_receipts_provider_claim_idx
  ON public.billing_reconciliation_receipts (account_id, channel_id, currency, provider_request_id)
  WHERE NOT identity_conflict;

CREATE UNIQUE INDEX billing_reconciliation_receipts_evidence_claim_idx
  ON public.billing_reconciliation_receipts (account_id, channel_id, currency, evidence_ref)
  WHERE NOT identity_conflict;

CREATE OR REPLACE VIEW public.supplier_accounting_current AS
SELECT DISTINCT ON (id) * FROM public.supplier_accounting_connection_versions
ORDER BY id, revision DESC;

ALTER TABLE public.supplier_receipt_inbox ADD COLUMN review_reason text;
UPDATE public.supplier_receipt_inbox SET review_reason = 'requires_review' WHERE status = 'REVIEW';
ALTER TABLE public.supplier_receipt_inbox ADD CONSTRAINT supplier_receipt_inbox_review_reason_check
  CHECK ((status = 'REVIEW') = (review_reason IS NOT NULL));

CREATE INDEX supplier_receipt_inbox_review_idx
  ON public.supplier_receipt_inbox (account_id, source, received_at DESC, evidence_ref)
  WHERE status = 'REVIEW';
