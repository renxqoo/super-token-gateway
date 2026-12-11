ALTER TABLE public.supplier_receipt_inbox
  DROP CONSTRAINT supplier_receipt_inbox_status_check,
  ADD CONSTRAINT supplier_receipt_inbox_status_check
    CHECK (status IN ('PENDING', 'MATCHED', 'REVIEW', 'ARCHIVED')),
  ADD COLUMN review_revision integer NOT NULL DEFAULT 1 CHECK (review_revision > 0),
  ADD COLUMN conflicting_receipt jsonb CHECK (jsonb_typeof(conflicting_receipt) = 'object'),
  ADD COLUMN review_history jsonb NOT NULL DEFAULT '[]'::jsonb CHECK (jsonb_typeof(review_history) = 'array'),
  ADD COLUMN match_until timestamptz;

UPDATE public.supplier_receipt_inbox SET match_until = received_at + interval '7 days';

ALTER TABLE public.supplier_receipt_inbox
  ALTER COLUMN match_until SET DEFAULT (now() + interval '7 days'),
  ALTER COLUMN match_until SET NOT NULL;
