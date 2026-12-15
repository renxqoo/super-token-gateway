CREATE TABLE public.playground_generations (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  model text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('text', 'image', 'video', 'audio')),
  operation text NOT NULL,
  request_id text,
  task_id text,
  status text NOT NULL DEFAULT 'completed' CHECK (status IN ('queued', 'processing', 'completed', 'failed')),
  prompt_excerpt text NOT NULL DEFAULT '',
  params_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  assets_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX idx_playground_generations_lookup
  ON public.playground_generations (user_id, billing_account_id, model, kind, created_at DESC, id DESC);

CREATE TABLE public.playground_references (
  id uuid PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  billing_account_id uuid NOT NULL REFERENCES public.billing_accounts(id) ON DELETE CASCADE,
  model text NOT NULL,
  operation text NOT NULL,
  role text NOT NULL,
  filename text NOT NULL,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 20971520),
  sha256 text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_playground_references_expires
  ON public.playground_references (expires_at);
