ALTER TABLE public.channels
  ADD COLUMN provider_binding_revision bigint NOT NULL DEFAULT 0;
