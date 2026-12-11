ALTER TABLE public.channels
  ADD COLUMN onboarding_revision bigint CHECK (onboarding_revision >= 0);
