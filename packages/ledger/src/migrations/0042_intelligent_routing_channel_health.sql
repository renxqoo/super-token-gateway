CREATE TABLE public.channel_health_minute_rollups (
    bucket_minute timestamptz NOT NULL,
    node_id text NOT NULL,
    channel_id uuid NOT NULL,
    model text NOT NULL DEFAULT '',
    attempts_total bigint NOT NULL DEFAULT 0 CHECK (attempts_total >= 0),
    success_total bigint NOT NULL DEFAULT 0 CHECK (success_total >= 0),
    complete_deliveries bigint NOT NULL DEFAULT 0 CHECK (complete_deliveries >= 0),
    connect_failures bigint NOT NULL DEFAULT 0 CHECK (connect_failures >= 0),
    funding_failures bigint NOT NULL DEFAULT 0 CHECK (funding_failures >= 0),
    quota_depleted_failures bigint NOT NULL DEFAULT 0 CHECK (quota_depleted_failures >= 0),
    auth_failures bigint NOT NULL DEFAULT 0 CHECK (auth_failures >= 0),
    rate_limit_failures bigint NOT NULL DEFAULT 0 CHECK (rate_limit_failures >= 0),
    saturated_failures bigint NOT NULL DEFAULT 0 CHECK (saturated_failures >= 0),
    upstream_5xx_failures bigint NOT NULL DEFAULT 0 CHECK (upstream_5xx_failures >= 0),
    logical_stream_failures bigint NOT NULL DEFAULT 0 CHECK (logical_stream_failures >= 0),
    first_content_timeouts bigint NOT NULL DEFAULT 0 CHECK (first_content_timeouts >= 0),
    stream_interruptions bigint NOT NULL DEFAULT 0 CHECK (stream_interruptions >= 0),
    client_errors bigint NOT NULL DEFAULT 0 CHECK (client_errors >= 0),
    client_aborts bigint NOT NULL DEFAULT 0 CHECK (client_aborts >= 0),
    failover_out_total bigint NOT NULL DEFAULT 0 CHECK (failover_out_total >= 0),
    failover_in_success_total bigint NOT NULL DEFAULT 0 CHECK (failover_in_success_total >= 0),
    in_place_cache_retries bigint NOT NULL DEFAULT 0 CHECK (in_place_cache_retries >= 0),
    ambiguous_retry_blocked bigint NOT NULL DEFAULT 0 CHECK (ambiguous_retry_blocked >= 0),
    margin_guard_blocked bigint NOT NULL DEFAULT 0 CHECK (margin_guard_blocked >= 0),
    subsidy_loss_atoms numeric(38, 0) NOT NULL DEFAULT 0 CHECK (subsidy_loss_atoms >= 0),
    ttft_buckets bigint[] NOT NULL DEFAULT ARRAY[0,0,0,0,0,0,0,0,0,0,0,0,0,0]::bigint[]
        CHECK (array_length(ttft_buckets, 1) = 14),
    ttft_sum_ms bigint NOT NULL DEFAULT 0 CHECK (ttft_sum_ms >= 0),
    ttft_count bigint NOT NULL DEFAULT 0 CHECK (ttft_count >= 0),
    output_tokens_total bigint NOT NULL DEFAULT 0 CHECK (output_tokens_total >= 0),
    generation_ms_total bigint NOT NULL DEFAULT 0 CHECK (generation_ms_total >= 0),
    input_tokens_total bigint NOT NULL DEFAULT 0 CHECK (input_tokens_total >= 0),
    cached_input_tokens_total bigint NOT NULL DEFAULT 0 CHECK (cached_input_tokens_total >= 0),
    cache_write_tokens_total bigint NOT NULL DEFAULT 0 CHECK (cache_write_tokens_total >= 0),
    updated_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (bucket_minute, node_id, channel_id, model)
);

CREATE INDEX channel_health_minute_rollups_channel_idx
    ON public.channel_health_minute_rollups (channel_id, bucket_minute DESC);

CREATE INDEX channel_health_minute_rollups_bucket_idx
    ON public.channel_health_minute_rollups (bucket_minute DESC);

CREATE TABLE public.channel_health_events (
    id uuid PRIMARY KEY,
    occurred_at timestamptz NOT NULL DEFAULT now(),
    node_id text NOT NULL,
    channel_id uuid,
    account_id uuid,
    model text,
    event_type text NOT NULL CHECK (event_type IN (
        'CIRCUIT_OPEN',
        'CIRCUIT_HALF_OPEN',
        'CIRCUIT_SLOW_START',
        'CIRCUIT_CLOSED',
        'RATE_LIMIT_COOLDOWN',
        'FUNDING_COOLDOWN',
        'FUNDING_CLEARED',
        'QUOTA_QUARANTINE',
        'AUTH_QUARANTINE',
        'PROBE_SUCCEEDED',
        'PROBE_FAILED',
        'MANUAL_RESET',
        'MANUAL_OVERRIDE',
        'SUBSIDY_BUDGET_WARN',
        'SUBSIDY_BUDGET_EXHAUSTED'
    )),
    severity text NOT NULL CHECK (severity IN ('info', 'warn', 'critical')),
    reason text,
    detail jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(detail) = 'object')
);

CREATE INDEX channel_health_events_channel_idx
    ON public.channel_health_events (channel_id, occurred_at DESC, id DESC)
    WHERE channel_id IS NOT NULL;

CREATE INDEX channel_health_events_occurred_idx
    ON public.channel_health_events (occurred_at DESC, id DESC);

CREATE TABLE public.channel_runtime_overrides (
    channel_id uuid PRIMARY KEY REFERENCES public.channels(id) ON DELETE CASCADE,
    mode text NOT NULL DEFAULT 'NORMAL' CHECK (mode IN ('NORMAL', 'DRAINED', 'DEWEIGHTED')),
    weight_factor numeric(5, 4) NOT NULL DEFAULT 1.0000 CHECK (weight_factor > 0 AND weight_factor <= 1),
    reason text,
    expires_at timestamptz,
    updated_by text,
    updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE public.inference_request_logs
    ADD COLUMN IF NOT EXISTS channel_id uuid,
    ADD COLUMN IF NOT EXISTS failure_kind text;

CREATE INDEX IF NOT EXISTS inference_request_logs_channel_id_started_idx
    ON public.inference_request_logs (channel_id, started_at DESC, request_id DESC)
    WHERE channel_id IS NOT NULL;

DO $$
BEGIN
    IF to_regrole('stg_data') IS NOT NULL THEN
        GRANT SELECT, INSERT, UPDATE ON public.channel_health_minute_rollups TO stg_data;
        GRANT SELECT, INSERT ON public.channel_health_events TO stg_data;
        GRANT SELECT ON public.channel_runtime_overrides TO stg_data;
        GRANT SELECT (request_id, attempt_id, state, verdict)
            ON public.billing_reconciliation_receipts TO stg_data;
    END IF;
    IF to_regrole('stg_control') IS NOT NULL THEN
        GRANT SELECT ON public.channel_health_minute_rollups TO stg_control;
        GRANT SELECT, INSERT ON public.channel_health_events TO stg_control;
        GRANT SELECT, INSERT, UPDATE, DELETE ON public.channel_runtime_overrides TO stg_control;
    END IF;
    IF to_regrole('stg_worker') IS NOT NULL THEN
        GRANT SELECT, DELETE ON public.channel_health_minute_rollups TO stg_worker;
        GRANT SELECT, INSERT, DELETE ON public.channel_health_events TO stg_worker;
        GRANT SELECT ON public.channel_runtime_overrides TO stg_worker;
    END IF;
    IF to_regrole('stg_audit') IS NOT NULL THEN
        GRANT SELECT ON public.channel_health_minute_rollups, public.channel_health_events, public.channel_runtime_overrides TO stg_audit;
    END IF;
END
$$;
