ALTER TABLE public.organizations
  ADD COLUMN IF NOT EXISTS is_internal BOOLEAN NOT NULL DEFAULT false;

CREATE INDEX IF NOT EXISTS organizations_kind_internal_created_idx
  ON public.organizations (is_internal, kind, created_at DESC, id DESC);

UPDATE public.organizations o
SET is_internal = true
WHERE o.kind = 'PERSONAL'
  AND o.is_internal = false
  AND EXISTS (
    SELECT 1
    FROM public.org_members m
    JOIN public.users u ON u.id = m.user_id
    WHERE m.organization_id = o.id
      AND m.role = 'OWNER'
      AND u.role = 'SUPER_ADMIN'
  )
  AND NOT EXISTS (
    SELECT 1
    FROM public.payment_orders po
    WHERE po.organization_id = o.id
  );

CREATE TABLE public.enterprise_applications (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  applicant_user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  company_name TEXT NOT NULL,
  slug TEXT,
  settlement_currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  legal_name TEXT NOT NULL DEFAULT '',
  tax_id TEXT,
  billing_email TEXT,
  contact_name TEXT,
  contact_phone TEXT,
  expected_monthly_spend_note TEXT,
  status TEXT NOT NULL DEFAULT 'PENDING',
  reviewed_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reviewed_at TIMESTAMPTZ,
  review_note TEXT,
  created_organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT enterprise_applications_company_name_check
    CHECK (char_length(btrim(company_name)) BETWEEN 1 AND 120),
  CONSTRAINT enterprise_applications_status_check
    CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'CANCELLED')),
  CONSTRAINT enterprise_applications_review_consistency_check CHECK (
    (status IN ('PENDING', 'CANCELLED') AND reviewed_at IS NULL AND created_organization_id IS NULL)
    OR (status = 'APPROVED' AND reviewed_at IS NOT NULL)
    OR (status = 'REJECTED' AND reviewed_at IS NOT NULL AND created_organization_id IS NULL)
  )
);

CREATE UNIQUE INDEX enterprise_applications_pending_company_uidx
  ON public.enterprise_applications (applicant_user_id, lower(btrim(company_name)))
  WHERE status = 'PENDING';

CREATE INDEX enterprise_applications_status_created_idx
  ON public.enterprise_applications (status, created_at DESC, id DESC);

CREATE INDEX enterprise_applications_applicant_created_idx
  ON public.enterprise_applications (applicant_user_id, created_at DESC, id DESC);
