CREATE TABLE public.route_quarantines (
    scope text NOT NULL CHECK (scope IN ('route', 'channel', 'account')),
    scope_id uuid NOT NULL,
    operation text NOT NULL,
    reason text NOT NULL CHECK (reason IN ('auth_error', 'upstream_quota_depleted', 'model_unavailable')),
    origin_channel_id uuid NOT NULL,
    origin_route_id uuid NOT NULL,
    origin_operation text NOT NULL,
    origin_stream boolean NOT NULL,
    configuration text NOT NULL,
    incident_id uuid NOT NULL DEFAULT gen_random_uuid(),
    retry_at timestamptz NOT NULL,
    observed_at timestamptz NOT NULL,
    lease_id uuid,
    lease_until timestamptz,
    probe_target text,
    consecutive_successes integer NOT NULL DEFAULT 0,
    verified_routes jsonb NOT NULL DEFAULT '{}',
    resolved_at timestamptz,
    PRIMARY KEY (scope, scope_id, operation, reason),
    CHECK ((scope = 'route') = (operation <> ''))
);

CREATE INDEX route_quarantines_resolved_at_idx ON public.route_quarantines (resolved_at);

DO $$
BEGIN
    IF to_regrole('stg_data') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.route_quarantines TO stg_data;
    END IF;
END $$;

CREATE FUNCTION public.route_quarantine_epoch_matches(expected_version bigint)
RETURNS boolean
LANGUAGE sql VOLATILE SECURITY DEFINER
SET search_path = pg_catalog
AS $$
    SELECT COALESCE((
        SELECT version = expected_version FROM public.config_epoch WHERE id = 1 FOR SHARE
    ), false)
$$;

REVOKE ALL ON FUNCTION public.route_quarantine_epoch_matches(bigint) FROM PUBLIC;

DO $$
BEGIN
    IF to_regrole('stg_data') IS NOT NULL THEN
        GRANT EXECUTE ON FUNCTION public.route_quarantine_epoch_matches(bigint) TO stg_data;
    END IF;
END $$;
