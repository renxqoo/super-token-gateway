ALTER TABLE public.billing_accounts ADD COLUMN enterprise_managed boolean NOT NULL DEFAULT false;
ALTER TABLE public.org_members
    ADD COLUMN scope_id uuid NOT NULL DEFAULT gen_random_uuid(),
    ADD COLUMN enterprise_synced boolean NOT NULL DEFAULT false,
    ADD COLUMN enterprise_sync_retry_at timestamptz,
    ADD COLUMN enterprise_revision integer NOT NULL DEFAULT 1 CHECK (enterprise_revision > 0),
    ADD COLUMN enterprise_removal_pending boolean NOT NULL DEFAULT false;
ALTER TABLE public.org_members ADD CONSTRAINT org_members_scope_id_key UNIQUE (scope_id);
ALTER TABLE public.org_invitations ADD COLUMN accepted_scope_id uuid UNIQUE
    CHECK (accepted_scope_id IS NULL OR status = 'ACCEPTED');
ALTER TABLE public.api_key_records ADD COLUMN enterprise_member_id uuid;
CREATE INDEX api_key_records_member_idx ON public.api_key_records (billing_account_id, enterprise_member_id)
    WHERE enterprise_member_id IS NOT NULL;

CREATE TABLE public.enterprise_membership_history (
    id uuid PRIMARY KEY,
    org_id uuid NOT NULL REFERENCES public.organizations(id),
    user_id uuid NOT NULL REFERENCES public.users(id)
);

CREATE TABLE public.enterprise_applications (
    id uuid PRIMARY KEY,
    applicant_id uuid NOT NULL REFERENCES public.users(id),
    name text NOT NULL,
    currency text NOT NULL,
    purpose text NOT NULL,
    origin text NOT NULL CHECK (origin IN ('CLIENT', 'PLATFORM')),
    status text NOT NULL CHECK (status IN ('PENDING', 'APPROVED', 'REJECTED', 'WITHDRAWN')),
    organization_id uuid UNIQUE REFERENCES public.organizations(id),
    billing_account_id uuid UNIQUE REFERENCES public.billing_accounts(id),
    decision_id uuid,
    decided_by uuid REFERENCES public.users(id),
    decision_reason text,
    created_at timestamptz NOT NULL DEFAULT now(),
    decided_at timestamptz,
    opened_at timestamptz,
    CHECK ((status = 'APPROVED') = (organization_id IS NOT NULL AND billing_account_id IS NOT NULL))
);

CREATE INDEX enterprise_applications_applicant_idx
    ON public.enterprise_applications (applicant_id, created_at DESC, id DESC);
CREATE INDEX enterprise_applications_state_idx
    ON public.enterprise_applications (status, created_at DESC, id DESC);

CREATE TABLE public.console_mail_jobs (
    id uuid PRIMARY KEY,
    resource_id uuid NOT NULL,
    kind text NOT NULL CHECK (kind IN ('ACCOUNT_ACTIVATION', 'MEMBER_INVITATION')),
    ciphertext text,
    attempts integer NOT NULL DEFAULT 0,
    due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    expires_at timestamptz NOT NULL,
    claim uuid,
    sent_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE INDEX console_mail_jobs_due_idx ON public.console_mail_jobs (due_at, id) WHERE ciphertext IS NOT NULL;
CREATE INDEX console_mail_jobs_resource_idx ON public.console_mail_jobs (resource_id, created_at DESC);

CREATE TABLE public.console_user_invitations (
    id uuid PRIMARY KEY,
    email text NOT NULL,
    display_name text NOT NULL,
    kind text NOT NULL CHECK (kind IN ('ACCOUNT', 'ENTERPRISE_OWNER')),
    created_by uuid NOT NULL REFERENCES public.users(id),
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    revoked_at timestamptz,
    used_at timestamptz,
    user_id uuid REFERENCES public.users(id),
    UNIQUE (id, kind)
);

CREATE UNIQUE INDEX console_user_invitations_active_email_idx
    ON public.console_user_invitations (email) WHERE revoked_at IS NULL AND used_at IS NULL;

CREATE TABLE public.pending_enterprise_openings (
    id uuid PRIMARY KEY,
    invitation_kind text NOT NULL DEFAULT 'ENTERPRISE_OWNER' CHECK (invitation_kind = 'ENTERPRISE_OWNER'),
    name text NOT NULL,
    currency text NOT NULL,
    purpose text NOT NULL,
    approver_id uuid NOT NULL REFERENCES public.users(id),
    created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
    completed_at timestamptz,
    FOREIGN KEY (id, invitation_kind) REFERENCES public.console_user_invitations(id, kind)
);

CREATE TABLE public.enterprise_legacy_migrations (
    org_id uuid PRIMARY KEY REFERENCES public.organizations(id),
    operation_id uuid NOT NULL UNIQUE,
    billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id),
    actor_id uuid NOT NULL REFERENCES public.users(id),
    reason text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT clock_timestamp()
);
ALTER TABLE public.users DROP CONSTRAINT users_status_check;
ALTER TABLE public.users ALTER COLUMN password_hash DROP NOT NULL;
ALTER TABLE public.users
    ADD CONSTRAINT users_status_check CHECK (status IN ('ACTIVE', 'SUSPENDED', 'PENDING_ACTIVATION')),
    ADD CONSTRAINT users_pending_activation_check CHECK (
        (status = 'PENDING_ACTIVATION') = (password_hash IS NULL)
        AND (status <> 'PENDING_ACTIVATION' OR NOT is_platform_admin)
    );
