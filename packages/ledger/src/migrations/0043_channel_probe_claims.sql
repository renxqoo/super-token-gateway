CREATE TABLE public.channel_probe_claims (
    channel_id uuid PRIMARY KEY REFERENCES public.channels(id) ON DELETE CASCADE,
    next_probe_at timestamptz NOT NULL,
    claim_id uuid,
    consecutive_successes integer NOT NULL DEFAULT 0 CHECK (consecutive_successes >= 0)
);

DO $$
BEGIN
    IF to_regrole('stg_data') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE ON public.channel_probe_claims TO stg_data;
    END IF;
END
$$;
