ALTER TABLE public.channels ADD COLUMN state text NOT NULL DEFAULT 'DRAFT',
  ADD COLUMN connection_revision bigint NOT NULL DEFAULT 1,
  ADD COLUMN verified_connection_revision bigint;

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM public.channels WHERE enabled) THEN
    IF to_regclass('public.channel_lifecycle_cutover_proofs') IS NULL THEN
      RAISE EXCEPTION 'Active channels require connection verification before lifecycle cutover';
    END IF;
    IF EXISTS (
      SELECT FROM public.channels c WHERE c.enabled AND NOT EXISTS (
        SELECT FROM public.channel_lifecycle_cutover_proofs proof
        WHERE proof.target_state = 'ACTIVE' AND proof.channel_id = c.id AND proof.config_revision = c.config_revision
          AND proof.adapter_version_id = c.adapter_version_id
          AND proof.verified_at <= now() AND proof.verified_at >= now() - interval '24 hours'
      )
    ) THEN
      RAISE EXCEPTION 'Active channel verification does not match the current configuration';
    END IF;
  END IF;
END $$;

UPDATE public.channels SET state = CASE WHEN enabled THEN 'ACTIVE' ELSE 'PAUSED' END,
  verified_connection_revision = CASE WHEN enabled THEN 1 END;

DO $$
BEGIN
  IF to_regclass('public.channel_lifecycle_cutover_proofs') IS NOT NULL THEN
    IF EXISTS (
      SELECT FROM public.channel_lifecycle_cutover_proofs proof
      LEFT JOIN public.channels channel ON channel.id = proof.channel_id
        AND channel.config_revision = proof.config_revision
        AND channel.adapter_version_id = proof.adapter_version_id
        AND NOT channel.enabled
      WHERE proof.target_state = 'DRAFT' AND channel.id IS NULL
    ) THEN
      RAISE EXCEPTION 'Draft channel mapping does not match the current configuration';
    END IF;
    UPDATE public.channels channel SET state = 'DRAFT'
    FROM public.channel_lifecycle_cutover_proofs proof
    WHERE proof.target_state = 'DRAFT' AND proof.channel_id = channel.id;
  END IF;
END $$;

DROP TABLE IF EXISTS public.channel_lifecycle_cutover_proofs;

ALTER TABLE public.channels DROP COLUMN enabled,
  ADD CONSTRAINT channels_lifecycle_state_check CHECK (state IN ('DRAFT', 'ACTIVE', 'PAUSED')),
  ADD CONSTRAINT channels_lifecycle_revision_check CHECK (connection_revision > 0 AND
    ((verified_connection_revision IS NULL AND state <> 'ACTIVE') OR (verified_connection_revision IS NOT NULL AND verified_connection_revision = connection_revision)));

ALTER TABLE public.async_tasks
  ADD COLUMN upstream_base_url text,
  ADD COLUMN upstream_secret_ciphertext text,
  ADD COLUMN upstream_adapter_config jsonb;

UPDATE public.async_tasks task
SET upstream_base_url = channel.base_url, upstream_secret_ciphertext = channel.secret_ciphertext,
    upstream_adapter_config = channel.adapter_config
FROM public.channels channel WHERE channel.id = task.channel_id AND task.status IN ('QUEUED','PROCESSING');

CREATE FUNCTION public.invalidate_channel_connection() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF (OLD.account_id, OLD.base_url, OLD.secret_ciphertext, OLD.adapter_version_id, OLD.adapter_config)
     IS DISTINCT FROM (NEW.account_id, NEW.base_url, NEW.secret_ciphertext, NEW.adapter_version_id, NEW.adapter_config) THEN
    NEW.connection_revision := OLD.connection_revision + 1;
    NEW.verified_connection_revision := NULL;
    IF NEW.state = 'ACTIVE' THEN NEW.state := 'PAUSED'; END IF;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER channel_connection_changed BEFORE UPDATE ON public.channels
FOR EACH ROW EXECUTE FUNCTION public.invalidate_channel_connection();

UPDATE public.config_epoch SET version = version + 1 WHERE id = 1;
