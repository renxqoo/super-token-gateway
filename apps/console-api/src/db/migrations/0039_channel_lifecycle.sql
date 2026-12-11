ALTER TABLE public.channels ADD COLUMN state text NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN pending_state text CHECK (pending_state IN ('ACTIVE', 'PAUSED')),
  ADD COLUMN connection_revision bigint NOT NULL DEFAULT 0,
  ADD COLUMN verified_connection_revision bigint;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.channels WHERE sync_status <> 'SYNCED' OR secret_sync_pending) THEN
    RAISE EXCEPTION 'Drain pending channel changes before lifecycle cutover';
  END IF;
  IF EXISTS (SELECT 1 FROM public.channels WHERE enabled) THEN
    IF to_regclass('public.channel_lifecycle_cutover_proofs') IS NULL THEN
      RAISE EXCEPTION 'Active channels require connection verification before lifecycle cutover';
    END IF;
    IF EXISTS (
      SELECT FROM public.channels c WHERE c.enabled AND NOT EXISTS (
        SELECT FROM public.channel_lifecycle_cutover_proofs proof
        WHERE proof.target_state = 'ACTIVE' AND proof.channel_id = c.id AND proof.config_revision = c.provider_binding_revision
          AND proof.adapter_version_id = c.adapter_version_id
          AND proof.verified_at <= now() AND proof.verified_at >= now() - interval '24 hours'
      )
    ) THEN
      RAISE EXCEPTION 'Active channel verification does not match the current configuration';
    END IF;
  END IF;
  IF EXISTS (SELECT FROM public.channels WHERE NOT enabled AND onboarding_revision IS NOT NULL) THEN
    IF to_regclass('public.channel_lifecycle_cutover_proofs') IS NULL THEN
      RAISE EXCEPTION 'Stage the same draft channels in Console and Gateway before lifecycle cutover';
    END IF;
    IF EXISTS (
      SELECT FROM public.channels c WHERE NOT c.enabled AND c.onboarding_revision IS NOT NULL AND NOT EXISTS (
        SELECT FROM public.channel_lifecycle_cutover_proofs proof
        WHERE proof.target_state = 'DRAFT' AND proof.channel_id = c.id
          AND proof.config_revision = c.provider_binding_revision AND proof.adapter_version_id = c.adapter_version_id
      )
    ) THEN
      RAISE EXCEPTION 'Draft channel mapping does not match the current configuration';
    END IF;
  END IF;
END $$;

UPDATE public.channels
SET state = CASE WHEN enabled THEN 'ACTIVE' WHEN onboarding_revision IS NOT NULL THEN 'DRAFT' ELSE 'PAUSED' END,
  connection_revision = 1,
  verified_connection_revision = CASE WHEN enabled THEN 1 END;

DROP TABLE IF EXISTS public.channel_lifecycle_cutover_proofs;

ALTER TABLE public.channels DROP COLUMN enabled, DROP COLUMN onboarding_revision,
  ADD CONSTRAINT channels_lifecycle_state_check CHECK (state IN ('DRAFT', 'ACTIVE', 'PAUSED')),
  ADD CONSTRAINT channels_lifecycle_revision_check CHECK (connection_revision >= 0 AND
    ((verified_connection_revision IS NULL AND state <> 'ACTIVE') OR (verified_connection_revision IS NOT NULL AND verified_connection_revision = connection_revision)));
