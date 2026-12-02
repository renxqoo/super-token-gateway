CREATE TABLE IF NOT EXISTS public.billing_account_preferences (
  billing_account_id uuid PRIMARY KEY REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  default_provider_sort text NOT NULL DEFAULT 'default' CHECK (default_provider_sort IN ('default', 'price', 'latency', 'throughput')),
  allowed_providers text[] NOT NULL DEFAULT '{}'::text[],
  ignored_providers text[] NOT NULL DEFAULT '{}'::text[],
  fallback_models text[] NOT NULL DEFAULT '{}'::text[],
  zdr_only boolean NOT NULL DEFAULT false,
  playground_presets jsonb NOT NULL DEFAULT '[]'::jsonb,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS public.org_billing_profiles (
  org_id uuid PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  legal_name text NOT NULL DEFAULT '',
  tax_id text NOT NULL DEFAULT '',
  billing_email text NOT NULL DEFAULT '',
  address_line1 text NOT NULL DEFAULT '',
  city text NOT NULL DEFAULT '',
  country text NOT NULL DEFAULT '',
  updated_at timestamptz NOT NULL DEFAULT now()
);
