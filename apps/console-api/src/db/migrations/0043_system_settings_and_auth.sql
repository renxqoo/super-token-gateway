ALTER TABLE public.users
  ADD COLUMN password_set boolean NOT NULL DEFAULT true;

ALTER TABLE public.console_mail_jobs
  DROP CONSTRAINT console_mail_jobs_kind_check;

ALTER TABLE public.console_mail_jobs
  ADD CONSTRAINT console_mail_jobs_kind_check
  CHECK (kind IN ('ACCOUNT_ACTIVATION', 'MEMBER_INVITATION', 'EMAIL_VERIFICATION', 'PASSWORD_RESET'));

CREATE TABLE public.console_system_settings (
  namespace text NOT NULL,
  setting_key text NOT NULL,
  enabled boolean NOT NULL DEFAULT false,
  config_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  secrets_ciphertext text,
  secret_key_id text,
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  updated_by uuid REFERENCES public.users(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (namespace, setting_key)
);

CREATE TABLE public.console_email_verifications (
  id uuid PRIMARY KEY,
  email text NOT NULL,
  purpose text NOT NULL CHECK (purpose IN ('REGISTER', 'PASSWORD_RESET')),
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0 CHECK (attempts >= 0),
  max_attempts integer NOT NULL DEFAULT 5 CHECK (max_attempts >= 1),
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_console_email_verifications_lookup
  ON public.console_email_verifications (lower(email), purpose, created_at DESC);

CREATE TABLE public.user_oauth_identities (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  provider text NOT NULL CHECK (provider IN ('github', 'google')),
  provider_user_id text NOT NULL,
  provider_email text,
  provider_username text,
  avatar_url text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (provider, provider_user_id),
  UNIQUE (user_id, provider)
);

CREATE INDEX idx_user_oauth_identities_user
  ON public.user_oauth_identities (user_id);

CREATE TABLE public.oauth_login_states (
  state_hash text PRIMARY KEY,
  provider text NOT NULL CHECK (provider IN ('github', 'google')),
  intent text NOT NULL CHECK (intent IN ('login', 'bind')),
  user_id uuid REFERENCES public.users(id) ON DELETE CASCADE,
  browser_binding_hash text NOT NULL,
  code_verifier text NOT NULL,
  nonce text,
  redirect_uri text NOT NULL,
  expires_at timestamptz NOT NULL,
  consumed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_oauth_login_states_expires
  ON public.oauth_login_states (expires_at);
