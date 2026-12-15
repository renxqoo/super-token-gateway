CREATE TABLE public.support_tickets (
  id uuid PRIMARY KEY,
  ticket_no text NOT NULL UNIQUE,
  user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  org_id uuid REFERENCES public.organizations(id) ON DELETE SET NULL,
  billing_account_id uuid REFERENCES public.billing_accounts(id) ON DELETE SET NULL,
  category text NOT NULL CHECK (category IN ('billing', 'technical', 'account', 'enterprise', 'other')),
  priority text NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  subject text NOT NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'pending_customer', 'resolved', 'closed')),
  version integer NOT NULL DEFAULT 1 CHECK (version >= 1),
  reference_type text CHECK (reference_type IS NULL OR reference_type IN ('request', 'task', 'order')),
  reference_id text,
  idempotency_key text,
  last_message_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_support_tickets_user_idempotency
  ON public.support_tickets (user_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_support_tickets_user_updated
  ON public.support_tickets (user_id, updated_at DESC);

CREATE INDEX idx_support_tickets_status_updated
  ON public.support_tickets (status, updated_at DESC);

CREATE TABLE public.support_messages (
  id uuid PRIMARY KEY,
  ticket_id uuid NOT NULL REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  author_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  author_role text NOT NULL CHECK (author_role IN ('customer', 'staff')),
  body text NOT NULL,
  idempotency_key text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX idx_support_messages_ticket_idempotency
  ON public.support_messages (ticket_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_support_messages_ticket_created
  ON public.support_messages (ticket_id, created_at ASC, id ASC);

CREATE TABLE public.support_attachments (
  id uuid PRIMARY KEY,
  ticket_id uuid REFERENCES public.support_tickets(id) ON DELETE CASCADE,
  message_id uuid REFERENCES public.support_messages(id) ON DELETE CASCADE,
  uploader_user_id uuid NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  filename text NOT NULL,
  content_type text NOT NULL,
  byte_size integer NOT NULL CHECK (byte_size > 0 AND byte_size <= 5242880),
  sha256 text NOT NULL,
  storage_key text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX idx_support_attachments_ticket
  ON public.support_attachments (ticket_id, created_at ASC);

CREATE INDEX idx_support_attachments_message
  ON public.support_attachments (message_id, created_at ASC);
