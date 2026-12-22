CREATE TABLE public.currencies (
  code TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  symbol TEXT NOT NULL,
  decimals SMALLINT NOT NULL,
  minor_digits SMALLINT NOT NULL DEFAULT 2,
  kind TEXT NOT NULL,
  settlement_enabled BOOLEAN NOT NULL DEFAULT true,
  fiat_payment_enabled BOOLEAN NOT NULL DEFAULT false,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT currencies_code_check CHECK (code ~ '^[A-Z]{3,8}$'),
  CONSTRAINT currencies_decimals_check CHECK (decimals BETWEEN 0 AND 9),
  CONSTRAINT currencies_minor_digits_check CHECK (minor_digits BETWEEN 0 AND 4),
  CONSTRAINT currencies_kind_check CHECK (kind IN ('FIAT', 'VIRTUAL')),
  CONSTRAINT currencies_virtual_payment_check CHECK (kind <> 'VIRTUAL' OR NOT fiat_payment_enabled)
);

INSERT INTO public.currencies (code, name, symbol, decimals, minor_digits, kind, settlement_enabled, fiat_payment_enabled) VALUES
  ('USD', 'US Dollar', '$', 9, 2, 'FIAT', true, true),
  ('CNY', 'Chinese Yuan', '¥', 9, 2, 'FIAT', true, true),
  ('POINTS', 'Service Points', 'pts', 6, 0, 'VIRTUAL', true, false)
ON CONFLICT (code) DO NOTHING;

CREATE TABLE public.fx_rate_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  base_currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  quote_currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  rate_numerator NUMERIC(38, 0) NOT NULL,
  rate_denominator NUMERIC(38, 0) NOT NULL,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  effective_to TIMESTAMPTZ,
  cancelled_at TIMESTAMPTZ,
  source_digest TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT fx_rate_versions_pair_diff_check CHECK (base_currency <> quote_currency),
  CONSTRAINT fx_rate_versions_base_not_points_check CHECK (base_currency <> 'POINTS'),
  CONSTRAINT fx_rate_versions_rate_numerator_check CHECK (rate_numerator > 0),
  CONSTRAINT fx_rate_versions_rate_denominator_check CHECK (rate_denominator > 0),
  CONSTRAINT fx_rate_versions_effective_window_check CHECK (effective_to IS NULL OR effective_to > effective_from),
  CONSTRAINT fx_rate_versions_source_digest_check CHECK (
    char_length(source_digest) = 64 AND ltrim(source_digest, '0123456789abcdef') = ''
  )
);

CREATE UNIQUE INDEX fx_rate_versions_active_pair_from_uidx
  ON public.fx_rate_versions (base_currency, quote_currency, effective_from)
  WHERE cancelled_at IS NULL;
CREATE INDEX fx_rate_versions_quote_effective_idx
  ON public.fx_rate_versions (quote_currency, base_currency, effective_from DESC)
  WHERE cancelled_at IS NULL;

DO $$
DECLARE
  v_raw_points text;
  v_points_per_usd numeric(38, 0) := 1000;
  v_seed_ts timestamptz := '2026-01-01T00:00:00Z'::timestamptz;
BEGIN
  SELECT trim(both '"' from value::text)
  INTO v_raw_points
  FROM public.platform_settings
  WHERE key = 'points_per_usd';

  IF v_raw_points IS NOT NULL AND v_raw_points ~ '^[1-9][0-9]{0,17}$' THEN
    v_points_per_usd := v_raw_points::numeric(38, 0);
  END IF;

  INSERT INTO public.fx_rate_versions (
    base_currency, quote_currency, rate_numerator, rate_denominator, effective_from, source_digest
  ) VALUES
    (
      'USD', 'POINTS', v_points_per_usd, 1, v_seed_ts,
      encode(pg_catalog.sha256(convert_to('seed:USD:POINTS:' || v_points_per_usd::text || ':1', 'UTF8')), 'hex')
    ),
    (
      'USD', 'CNY', 725, 100, v_seed_ts,
      encode(pg_catalog.sha256(convert_to('seed:USD:CNY:725:100', 'UTF8')), 'hex')
    ),
    (
      'CNY', 'USD', 100, 725, v_seed_ts,
      encode(pg_catalog.sha256(convert_to('seed:CNY:USD:100:725', 'UTF8')), 'hex')
    ),
    (
      'CNY', 'POINTS', 4 * v_points_per_usd, 29, v_seed_ts,
      encode(pg_catalog.sha256(convert_to('seed:CNY:POINTS:' || (4 * v_points_per_usd)::text || ':29', 'UTF8')), 'hex')
    )
  ON CONFLICT DO NOTHING;
END;
$$;

CREATE TABLE public.price_versions (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  model_id UUID REFERENCES public.models(id) ON DELETE CASCADE,
  operation TEXT NOT NULL DEFAULT '*',
  side TEXT NOT NULL,
  currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  basis TEXT NOT NULL DEFAULT 'PROVIDER_USAGE',
  rates JSONB NOT NULL DEFAULT '{}'::jsonb,
  ceilings JSONB NOT NULL DEFAULT '{}'::jsonb,
  pricing_spec JSONB NOT NULL DEFAULT '{}'::jsonb,
  version INTEGER NOT NULL DEFAULT 1,
  effective_from TIMESTAMPTZ NOT NULL DEFAULT now(),
  source TEXT NOT NULL DEFAULT 'MANUAL',
  source_digest TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT price_versions_side_check CHECK (side IN ('CUSTOMER', 'SUPPLIER')),
  CONSTRAINT price_versions_supplier_not_points_check CHECK (side <> 'SUPPLIER' OR currency <> 'POINTS'),
  CONSTRAINT price_versions_basis_check CHECK (
    basis IN ('PROVIDER_USAGE', 'INPUT_CHARACTERS', 'REQUEST_COMPLETION')
  ),
  CONSTRAINT price_versions_rates_check CHECK (jsonb_typeof(rates) = 'object'),
  CONSTRAINT price_versions_ceilings_check CHECK (jsonb_typeof(ceilings) = 'object'),
  CONSTRAINT price_versions_pricing_spec_check CHECK (jsonb_typeof(pricing_spec) = 'object'),
  CONSTRAINT price_versions_version_check CHECK (version >= 1),
  CONSTRAINT price_versions_source_check CHECK (source IN ('MANUAL', 'SYNC')),
  CONSTRAINT price_versions_source_digest_check CHECK (
    char_length(source_digest) = 64 AND ltrim(source_digest, '0123456789abcdef') = ''
  )
);

CREATE UNIQUE INDEX price_versions_model_scope_version_uidx
  ON public.price_versions (model_id, operation, side, currency, version)
  WHERE model_id IS NOT NULL;
CREATE INDEX price_versions_lookup_idx
  ON public.price_versions (model_id, operation, side, currency, effective_from DESC);

DO $$
DECLARE
  r record;
  v_side text;
  v_currency text;
  v_src_json jsonb;
  v_decimals integer;
  v_key text;
  v_raw text;
  v_dim text;
  v_unit_div numeric;
  v_num numeric;
  v_den numeric;
  v_frac text;
  v_scaled_num numeric;
  v_scaled_den numeric;
  v_g numeric;
  v_rational jsonb;
  v_rates jsonb;
  v_ceilings jsonb;
  v_spec jsonb;
  v_digest text;
  v_entries text[][] := ARRAY[
    ['input', 'input_tokens', '1000000'],
    ['output', 'output_tokens', '1000000'],
    ['cache_read', 'cached_input_tokens', '1000000'],
    ['cache_write_5m', 'cache_write_5m_tokens', '1000000'],
    ['cache_write_1h', 'cache_write_1h_tokens', '1000000'],
    ['image', 'images', '1'],
    ['reasoning', 'reasoning_rate', '1000000']
  ];
  v_idx integer;
  v_bundle integer;
BEGIN
  FOR r IN
    SELECT
      pc.id,
      pc.model_id,
      pc.version,
      pc.effective_from,
      pc.supplier_rates_usd,
      pc.customer_rates_usd,
      pc.customer_rates_points,
      pc.source,
      pc.created_at,
      m.context_window,
      m.max_output_tokens
    FROM public.pricing_catalog pc
    JOIN public.models m ON m.id = pc.model_id
    ORDER BY pc.model_id, pc.version
  LOOP
    FOR v_bundle IN 1..3 LOOP
      IF v_bundle = 1 THEN
        v_side := 'SUPPLIER';
        v_currency := 'USD';
        v_decimals := 9;
        v_src_json := r.supplier_rates_usd;
      ELSIF v_bundle = 2 THEN
        v_side := 'CUSTOMER';
        v_currency := 'USD';
        v_decimals := 9;
        v_src_json := r.customer_rates_usd;
      ELSE
        CONTINUE WHEN r.customer_rates_points IS NULL;
        v_side := 'CUSTOMER';
        v_currency := 'POINTS';
        v_decimals := 6;
        v_src_json := r.customer_rates_points;
      END IF;

      v_rates := '{}'::jsonb;
      v_ceilings := '{}'::jsonb;
      v_spec := '{}'::jsonb;

      FOR v_idx IN 1..array_length(v_entries, 1) LOOP
        v_key := v_entries[v_idx][1];
        v_dim := v_entries[v_idx][2];
        v_unit_div := v_entries[v_idx][3]::numeric;
        v_raw := v_src_json ->> v_key;
        CONTINUE WHEN v_raw IS NULL OR v_raw = '';

        IF position('/' IN v_raw) > 0 THEN
          v_num := split_part(v_raw, '/', 1)::numeric;
          v_den := split_part(v_raw, '/', 2)::numeric;
        ELSIF position('.' IN v_raw) > 0 THEN
          v_frac := split_part(v_raw, '.', 2);
          v_num := (split_part(v_raw, '.', 1) || v_frac)::numeric;
          v_den := power(10::numeric, char_length(v_frac));
        ELSE
          v_num := v_raw::numeric;
          v_den := 1;
        END IF;

        IF v_num = 0 THEN
          v_rational := jsonb_build_object('numerator', '0', 'denominator', '1');
        ELSE
          v_scaled_num := v_num * power(10::numeric, v_decimals);
          v_scaled_den := v_den * v_unit_div;
          v_g := pg_catalog.gcd(v_scaled_num, v_scaled_den);
          v_rational := jsonb_build_object(
            'numerator', trunc(v_scaled_num / v_g)::text,
            'denominator', trunc(v_scaled_den / v_g)::text
          );
        END IF;

        IF v_dim = 'reasoning_rate' THEN
          v_spec := jsonb_set(v_spec, '{reasoning_rate}', v_rational);
          v_ceilings := v_ceilings || jsonb_build_object('output_tokens', r.max_output_tokens::text);
        ELSE
          v_rates := v_rates || jsonb_build_object(v_dim, v_rational);
          IF v_dim = 'output_tokens' THEN
            v_ceilings := v_ceilings || jsonb_build_object(v_dim, r.max_output_tokens::text);
          ELSIF v_dim = 'images' THEN
            v_ceilings := v_ceilings || jsonb_build_object(v_dim, '10');
          ELSE
            v_ceilings := v_ceilings || jsonb_build_object(v_dim, r.context_window::text);
          END IF;
        END IF;
      END LOOP;

      v_digest := encode(
        pg_catalog.sha256(
          convert_to(
            r.id::text || ':' || v_side || ':' || v_currency || ':' || v_rates::text || ':' || v_spec::text,
            'UTF8'
          )
        ),
        'hex'
      );

      INSERT INTO public.price_versions (
        model_id, operation, side, currency, basis, rates, ceilings, pricing_spec,
        version, effective_from, source, source_digest, created_at
      ) VALUES (
        r.model_id, '*', v_side, v_currency, 'PROVIDER_USAGE', v_rates, v_ceilings, v_spec,
        r.version, r.effective_from, r.source, v_digest, r.created_at
      )
      ON CONFLICT DO NOTHING;
    END LOOP;
  END LOOP;
END;
$$;

CREATE TABLE public.pricing_modifiers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  layer TEXT NOT NULL,
  kind TEXT NOT NULL,
  stacking TEXT NOT NULL,
  priority INTEGER NOT NULL DEFAULT 0,
  enabled BOOLEAN NOT NULL DEFAULT true,
  effective_from TIMESTAMPTZ,
  effective_to TIMESTAMPTZ,
  time_windows JSONB NOT NULL DEFAULT '[]'::jsonb,
  match JSONB NOT NULL DEFAULT '{}'::jsonb,
  multiplier_numerator NUMERIC(38, 0),
  multiplier_denominator NUMERIC(38, 0),
  rate_card_price_version_id UUID REFERENCES public.price_versions(id) ON DELETE RESTRICT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT pricing_modifiers_layer_check CHECK (layer IN ('PRODUCT', 'COMMERCIAL')),
  CONSTRAINT pricing_modifiers_kind_check CHECK (kind IN ('MULTIPLIER', 'EXACT_RATE_CARD')),
  CONSTRAINT pricing_modifiers_stacking_check CHECK (
    stacking IN ('MULTIPLY', 'BEST_FOR_CUSTOMER', 'EXCLUSIVE')
  ),
  CONSTRAINT pricing_modifiers_effective_window_check CHECK (
    effective_from IS NULL OR effective_to IS NULL OR effective_to > effective_from
  ),
  CONSTRAINT pricing_modifiers_time_windows_check CHECK (jsonb_typeof(time_windows) = 'array'),
  CONSTRAINT pricing_modifiers_match_check CHECK (jsonb_typeof(match) = 'object'),
  CONSTRAINT pricing_modifiers_payload_check CHECK (
    (
      kind = 'MULTIPLIER'
      AND multiplier_numerator > 0
      AND multiplier_denominator > 0
      AND rate_card_price_version_id IS NULL
    )
    OR (
      kind = 'EXACT_RATE_CARD'
      AND rate_card_price_version_id IS NOT NULL
      AND stacking <> 'BEST_FOR_CUSTOMER'
      AND multiplier_numerator IS NULL
      AND multiplier_denominator IS NULL
    )
  )
);

CREATE INDEX pricing_modifiers_enabled_priority_idx
  ON public.pricing_modifiers (enabled, priority ASC, id ASC);

CREATE TABLE public.org_pricing_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  model_id UUID REFERENCES public.models(id) ON DELETE CASCADE,
  operation TEXT NOT NULL DEFAULT '*',
  override_kind TEXT NOT NULL,
  price_version_id UUID REFERENCES public.price_versions(id) ON DELETE RESTRICT,
  multiplier_numerator NUMERIC(38, 0),
  multiplier_denominator NUMERIC(38, 0),
  enabled BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT org_pricing_overrides_kind_check CHECK (
    override_kind IN ('EXACT_PRICE', 'MULTIPLIER')
  ),
  CONSTRAINT org_pricing_overrides_payload_check CHECK (
    (
      override_kind = 'EXACT_PRICE'
      AND model_id IS NOT NULL
      AND price_version_id IS NOT NULL
      AND multiplier_numerator IS NULL
      AND multiplier_denominator IS NULL
    )
    OR (
      override_kind = 'MULTIPLIER'
      AND multiplier_numerator > 0
      AND multiplier_denominator > 0
      AND price_version_id IS NULL
    )
  )
);

CREATE UNIQUE INDEX org_pricing_overrides_active_uidx
  ON public.org_pricing_overrides (
    organization_id,
    coalesce(model_id, '00000000-0000-0000-0000-000000000000'::uuid),
    operation
  )
  WHERE enabled;
CREATE INDEX org_pricing_overrides_org_idx ON public.org_pricing_overrides (organization_id);

CREATE TABLE public.org_billing_profiles (
  organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  legal_name TEXT NOT NULL DEFAULT '',
  tax_id TEXT,
  billing_email TEXT,
  address_line1 TEXT,
  city TEXT,
  country TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT org_billing_profiles_country_check CHECK (country IS NULL OR country ~ '^[A-Z]{2}$')
);

CREATE TABLE public.org_routing_preferences (
  organization_id UUID PRIMARY KEY REFERENCES public.organizations(id) ON DELETE CASCADE,
  default_provider_sort TEXT NOT NULL DEFAULT 'default',
  allowed_providers TEXT[] NOT NULL DEFAULT '{}'::text[],
  ignored_providers TEXT[] NOT NULL DEFAULT '{}'::text[],
  fallback_models TEXT[] NOT NULL DEFAULT '{}'::text[],
  zdr_only BOOLEAN NOT NULL DEFAULT false,
  playground_presets JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT org_routing_preferences_sort_check CHECK (
    default_provider_sort IN ('default', 'price', 'latency', 'throughput')
  ),
  CONSTRAINT org_routing_preferences_presets_check CHECK (jsonb_typeof(playground_presets) = 'object')
);

CREATE TABLE public.enterprise_member_allocations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  currency TEXT NOT NULL REFERENCES public.currencies(code) ON DELETE RESTRICT,
  allocated_atoms BIGINT NOT NULL,
  spent_atoms BIGINT NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  revoked_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  reason TEXT,
  allocation_version BIGINT NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT enterprise_member_allocations_allocated_check CHECK (allocated_atoms > 0),
  CONSTRAINT enterprise_member_allocations_spent_check CHECK (spent_atoms >= 0),
  CONSTRAINT enterprise_member_allocations_version_check CHECK (allocation_version >= 0)
);

CREATE UNIQUE INDEX enterprise_member_allocations_active_uidx
  ON public.enterprise_member_allocations (organization_id, user_id)
  WHERE revoked_at IS NULL;
CREATE INDEX enterprise_member_allocations_org_idx
  ON public.enterprise_member_allocations (organization_id, created_at DESC);
CREATE INDEX enterprise_member_allocations_expiry_idx
  ON public.enterprise_member_allocations (expires_at)
  WHERE revoked_at IS NULL AND expires_at IS NOT NULL;

CREATE TABLE public.channel_runtime_overrides (
  channel_id UUID PRIMARY KEY REFERENCES public.channels(id) ON DELETE CASCADE,
  forced_status TEXT NOT NULL DEFAULT 'NORMAL',
  weight_override INTEGER,
  priority_override INTEGER,
  reason TEXT,
  expires_at TIMESTAMPTZ,
  updated_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channel_runtime_overrides_status_check CHECK (
    forced_status IN ('NORMAL', 'DRAINING', 'DISABLED')
  ),
  CONSTRAINT channel_runtime_overrides_weight_check CHECK (
    weight_override IS NULL OR weight_override >= 0
  )
);

CREATE INDEX channel_runtime_overrides_expires_idx
  ON public.channel_runtime_overrides (expires_at)
  WHERE expires_at IS NOT NULL;

CREATE TABLE public.channel_health_events (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel_id UUID NOT NULL REFERENCES public.channels(id) ON DELETE CASCADE,
  channel_key_id UUID REFERENCES public.channel_keys(id) ON DELETE SET NULL,
  event_type TEXT NOT NULL,
  http_status INTEGER,
  latency_ms INTEGER,
  error_code TEXT,
  detail JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT channel_health_events_type_check CHECK (
    event_type IN (
      'PROBE_OK',
      'PROBE_FAIL',
      'CIRCUIT_OPEN',
      'CIRCUIT_RESET',
      'SOFT_BUDGET_DISABLED',
      'RUNTIME_OVERRIDE'
    )
  ),
  CONSTRAINT channel_health_events_http_status_check CHECK (
    http_status IS NULL OR (http_status >= 100 AND http_status <= 599)
  ),
  CONSTRAINT channel_health_events_latency_check CHECK (latency_ms IS NULL OR latency_ms >= 0),
  CONSTRAINT channel_health_events_detail_check CHECK (jsonb_typeof(detail) = 'object')
);

CREATE INDEX channel_health_events_channel_created_idx
  ON public.channel_health_events (channel_id, created_at DESC);
CREATE INDEX channel_health_events_created_idx
  ON public.channel_health_events (created_at DESC);

CREATE TABLE public.inference_request_logs (
  request_id UUID NOT NULL,
  started_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  charge_id UUID,
  organization_id UUID,
  api_key_id UUID,
  operation TEXT NOT NULL,
  model_public_id TEXT NOT NULL,
  channel_id UUID,
  http_status INTEGER NOT NULL,
  duration_ms INTEGER NOT NULL DEFAULT 0,
  ttft_ms INTEGER,
  error_code TEXT,
  error_message TEXT,
  response_id TEXT,
  app_referer TEXT,
  app_title TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}'::text[],
  attempts JSONB NOT NULL DEFAULT '[]'::jsonb,
  CONSTRAINT inference_request_logs_http_status_check CHECK (http_status >= 100 AND http_status <= 599),
  CONSTRAINT inference_request_logs_duration_check CHECK (duration_ms >= 0),
  CONSTRAINT inference_request_logs_ttft_check CHECK (ttft_ms IS NULL OR ttft_ms >= 0),
  CONSTRAINT inference_request_logs_attempts_check CHECK (jsonb_typeof(attempts) = 'array')
) PARTITION BY RANGE (started_at);

CREATE INDEX inference_request_logs_org_started_idx
  ON public.inference_request_logs (organization_id, started_at DESC);
CREATE INDEX inference_request_logs_request_id_idx
  ON public.inference_request_logs (request_id);
CREATE INDEX inference_request_logs_started_idx
  ON public.inference_request_logs (started_at DESC);

CREATE OR REPLACE FUNCTION public.prepare_inference_request_logs_month(p_month date) RETURNS boolean
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_part text;
  v_first timestamptz;
  v_next timestamptz;
BEGIN
  IF p_month IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date THEN
    RAISE EXCEPTION 'prepare_inference_request_logs_month requires the first day of a UTC month'
      USING ERRCODE = 'P0422';
  END IF;

  v_part := 'inference_request_logs_' || to_char(p_month, 'YYYYMM');
  v_first := p_month::timestamp AT TIME ZONE 'UTC';
  v_next := ((p_month + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = to_regclass('public.' || v_part)
      AND inhparent = 'public.inference_request_logs'::regclass
  ) THEN
    RETURN false;
  END IF;

  PERFORM pg_advisory_xact_lock(88421010);

  IF EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = to_regclass('public.' || v_part)
      AND inhparent = 'public.inference_request_logs'::regclass
  ) THEN
    RETURN false;
  END IF;

  EXECUTE format(
    'CREATE TABLE IF NOT EXISTS public.%I PARTITION OF public.inference_request_logs FOR VALUES FROM (%L) TO (%L)',
    v_part,
    v_first,
    v_next
  );
  RETURN true;
END;
$$;

CREATE OR REPLACE FUNCTION public.ensure_inference_request_logs_partitions(
  p_months_ahead integer DEFAULT 3
) RETURNS integer
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_offset integer;
  v_created integer := 0;
BEGIN
  IF p_months_ahead IS NULL OR p_months_ahead < 0 OR p_months_ahead > 24 THEN
    RAISE EXCEPTION 'p_months_ahead must be between 0 and 24'
      USING ERRCODE = 'P0422';
  END IF;

  FOR v_offset IN 0..p_months_ahead LOOP
    IF public.prepare_inference_request_logs_month(
      (v_cur_month + make_interval(months => v_offset))::date
    ) THEN
      v_created := v_created + 1;
    END IF;
  END LOOP;
  RETURN v_created;
END;
$$;

CREATE OR REPLACE FUNCTION public.drop_expired_inference_request_logs_partitions(
  p_retention_days integer DEFAULT 30
) RETURNS text[]
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_cutoff timestamptz;
  v_part record;
  v_part_month date;
  v_part_end timestamptz;
  v_dropped text[] := '{}'::text[];
BEGIN
  IF p_retention_days IS NULL OR p_retention_days < 1 OR p_retention_days > 3650 THEN
    RAISE EXCEPTION 'p_retention_days must be between 1 and 3650'
      USING ERRCODE = 'P0422';
  END IF;

  v_cutoff := clock_timestamp() - make_interval(days => p_retention_days);
  PERFORM pg_advisory_xact_lock(88421010);

  FOR v_part IN
    SELECT c.relname
    FROM pg_catalog.pg_inherits i
    JOIN pg_catalog.pg_class c ON c.oid = i.inhrelid
    JOIN pg_catalog.pg_namespace n ON n.oid = c.relnamespace
    WHERE i.inhparent = 'public.inference_request_logs'::regclass
      AND n.nspname = 'public'
      AND c.relname ~ '^inference_request_logs_[0-9]{6}$'
    ORDER BY c.relname ASC
  LOOP
    v_part_month := to_date(substring(v_part.relname FROM '[0-9]{6}$') || '01', 'YYYYMMDD');
    v_part_end := ((v_part_month + INTERVAL '1 month')::date)::timestamp AT TIME ZONE 'UTC';
    IF v_part_month < v_cur_month AND v_part_end < v_cutoff THEN
      EXECUTE format('ALTER TABLE public.inference_request_logs DETACH PARTITION public.%I', v_part.relname);
      EXECUTE format('DROP TABLE public.%I', v_part.relname);
      v_dropped := array_append(v_dropped, v_part.relname);
    END IF;
  END LOOP;

  RETURN v_dropped;
END;
$$;

SELECT public.ensure_inference_request_logs_partitions(3);

CREATE TABLE public.async_tasks (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id UUID NOT NULL UNIQUE,
  charge_id UUID,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE RESTRICT,
  api_key_id UUID REFERENCES public.api_keys(id) ON DELETE SET NULL,
  channel_id UUID REFERENCES public.channels(id) ON DELETE SET NULL,
  channel_key_id UUID REFERENCES public.channel_keys(id) ON DELETE SET NULL,
  model_public_id TEXT NOT NULL,
  operation TEXT NOT NULL,
  upstream_task_id TEXT,
  status TEXT NOT NULL DEFAULT 'QUEUED',
  user_cancelled BOOLEAN NOT NULL DEFAULT false,
  upstream_billed BOOLEAN NOT NULL DEFAULT false,
  failure_category TEXT,
  refund_eligibility TEXT NOT NULL DEFAULT 'PENDING',
  refund_tx_id UUID REFERENCES public.wallet_transactions(id) ON DELETE SET NULL,
  result_json JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ,
  CONSTRAINT async_tasks_operation_check CHECK (operation IN ('videos', 'batches')),
  CONSTRAINT async_tasks_status_check CHECK (
    status IN ('QUEUED', 'PROCESSING', 'SUCCEEDED', 'FAILED', 'CANCELLED')
  ),
  CONSTRAINT async_tasks_failure_category_check CHECK (
    failure_category IS NULL OR failure_category IN (
      'UPSTREAM_SYSTEM',
      'TIMEOUT',
      'USER_CANCELLED',
      'CONTENT_POLICY',
      'INVALID_INPUT',
      'UPSTREAM_BILLED',
      'UNKNOWN'
    )
  ),
  CONSTRAINT async_tasks_refund_eligibility_check CHECK (
    refund_eligibility IN (
      'PENDING',
      'AUTO_REFUNDED',
      'DENIED_USER_CANCELLED',
      'DENIED_POLICY_OR_CLIENT',
      'DENIED_UPSTREAM_BILLED',
      'DENIED_ABUSE_LIMIT',
      'MANUAL_REVIEW',
      'NOT_APPLICABLE'
    )
  ),
  CONSTRAINT async_tasks_result_json_check CHECK (
    result_json IS NULL OR jsonb_typeof(result_json) = 'object'
  )
);

CREATE INDEX async_tasks_org_created_idx ON public.async_tasks (organization_id, created_at DESC);
CREATE INDEX async_tasks_active_poll_idx
  ON public.async_tasks (status, updated_at ASC)
  WHERE status IN ('QUEUED', 'PROCESSING');
CREATE INDEX async_tasks_manual_review_idx
  ON public.async_tasks (refund_eligibility, created_at DESC)
  WHERE refund_eligibility = 'MANUAL_REVIEW';

CREATE TABLE public.alert_rules (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  threshold_atoms BIGINT NOT NULL,
  webhook_url TEXT,
  notify_email TEXT,
  cooldown_seconds INTEGER NOT NULL DEFAULT 3600,
  enabled BOOLEAN NOT NULL DEFAULT true,
  last_triggered_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT alert_rules_kind_check CHECK (kind IN ('LOW_BALANCE', 'DAILY_SPEND', 'ERROR_RATE')),
  CONSTRAINT alert_rules_threshold_check CHECK (threshold_atoms >= 0),
  CONSTRAINT alert_rules_error_rate_bounds_check CHECK (kind <> 'ERROR_RATE' OR threshold_atoms <= 10000),
  CONSTRAINT alert_rules_target_check CHECK (webhook_url IS NOT NULL OR notify_email IS NOT NULL),
  CONSTRAINT alert_rules_cooldown_check CHECK (cooldown_seconds >= 60 AND cooldown_seconds <= 604800)
);

CREATE INDEX alert_rules_org_idx ON public.alert_rules (organization_id, created_at DESC);
CREATE INDEX alert_rules_enabled_idx ON public.alert_rules (enabled) WHERE enabled;

CREATE TABLE public.alert_deliveries (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_id UUID NOT NULL REFERENCES public.alert_rules(id) ON DELETE CASCADE,
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  channel TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'PENDING',
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_http_status INTEGER,
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  delivered_at TIMESTAMPTZ,
  CONSTRAINT alert_deliveries_channel_check CHECK (channel IN ('WEBHOOK', 'EMAIL')),
  CONSTRAINT alert_deliveries_status_check CHECK (status IN ('PENDING', 'DELIVERED', 'FAILED')),
  CONSTRAINT alert_deliveries_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT alert_deliveries_attempts_check CHECK (attempts >= 0),
  CONSTRAINT alert_deliveries_http_status_check CHECK (
    last_http_status IS NULL OR (last_http_status >= 100 AND last_http_status <= 599)
  )
);

CREATE INDEX alert_deliveries_org_created_idx
  ON public.alert_deliveries (organization_id, created_at DESC);
CREATE INDEX alert_deliveries_pending_idx
  ON public.alert_deliveries (next_attempt_at ASC)
  WHERE status = 'PENDING';

CREATE TABLE public.usage_monitor_findings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id UUID NOT NULL REFERENCES public.organizations(id) ON DELETE CASCADE,
  api_key_id UUID REFERENCES public.api_keys(id) ON DELETE SET NULL,
  rule_code TEXT NOT NULL,
  severity TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'OPEN',
  window_start TIMESTAMPTZ NOT NULL,
  window_end TIMESTAMPTZ NOT NULL,
  metrics JSONB NOT NULL DEFAULT '{}'::jsonb,
  resolved_by_user_id UUID REFERENCES public.users(id) ON DELETE SET NULL,
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT usage_monitor_findings_rule_code_check CHECK (
    rule_code IN ('SPEND_SPIKE', 'ERROR_BURST', 'HIGH_REJECT_RATE', 'KEY_ABUSE')
  ),
  CONSTRAINT usage_monitor_findings_severity_check CHECK (severity IN ('INFO', 'WARN', 'CRITICAL')),
  CONSTRAINT usage_monitor_findings_status_check CHECK (status IN ('OPEN', 'ACKNOWLEDGED', 'RESOLVED')),
  CONSTRAINT usage_monitor_findings_window_check CHECK (window_end > window_start),
  CONSTRAINT usage_monitor_findings_metrics_check CHECK (jsonb_typeof(metrics) = 'object')
);

CREATE INDEX usage_monitor_findings_status_created_idx
  ON public.usage_monitor_findings (status, created_at DESC);
CREATE INDEX usage_monitor_findings_org_idx
  ON public.usage_monitor_findings (organization_id, created_at DESC);
CREATE UNIQUE INDEX usage_monitor_findings_dedup_uidx
  ON public.usage_monitor_findings (
    organization_id,
    coalesce(api_key_id, '00000000-0000-0000-0000-000000000000'::uuid),
    rule_code,
    window_start,
    window_end
  );

CREATE TABLE public.mail_jobs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  recipient_email TEXT NOT NULL,
  template TEXT NOT NULL,
  subject TEXT NOT NULL,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  status TEXT NOT NULL DEFAULT 'PENDING',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  last_error TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  sent_at TIMESTAMPTZ,
  CONSTRAINT mail_jobs_email_lower_check CHECK (recipient_email = lower(recipient_email)),
  CONSTRAINT mail_jobs_template_check CHECK (
    template IN ('ORG_INVITE', 'ALERT', 'PASSWORD_RESET')
  ),
  CONSTRAINT mail_jobs_payload_check CHECK (jsonb_typeof(payload) = 'object'),
  CONSTRAINT mail_jobs_status_check CHECK (status IN ('PENDING', 'SENT', 'FAILED')),
  CONSTRAINT mail_jobs_attempts_check CHECK (attempts >= 0)
);

CREATE INDEX mail_jobs_pending_idx
  ON public.mail_jobs (next_attempt_at ASC)
  WHERE status = 'PENDING';

ALTER TABLE public.organizations
  DROP CONSTRAINT organizations_currency_check,
  ADD CONSTRAINT organizations_settlement_currency_fkey
    FOREIGN KEY (settlement_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN customer_group_id TEXT;

ALTER TABLE public.org_members
  ADD COLUMN suspended BOOLEAN NOT NULL DEFAULT false;

ALTER TABLE public.api_keys
  ADD COLUMN member_user_id UUID,
  ADD COLUMN tags TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD CONSTRAINT api_keys_member_fkey
    FOREIGN KEY (organization_id, member_user_id)
    REFERENCES public.org_members(organization_id, user_id) ON DELETE CASCADE;

CREATE INDEX api_keys_org_member_idx
  ON public.api_keys (organization_id, member_user_id)
  WHERE member_user_id IS NOT NULL;

ALTER TABLE public.admin_audit_logs
  ADD COLUMN organization_id UUID REFERENCES public.organizations(id) ON DELETE SET NULL;

CREATE INDEX admin_audit_logs_org_created_idx
  ON public.admin_audit_logs (organization_id, created_at DESC)
  WHERE organization_id IS NOT NULL;

ALTER TABLE public.channels
  ADD COLUMN soft_budget_currency TEXT NOT NULL DEFAULT 'USD'
    REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN upstream_balance_snapshot JSONB,
  ADD CONSTRAINT channels_upstream_balance_snapshot_check CHECK (
    upstream_balance_snapshot IS NULL OR jsonb_typeof(upstream_balance_snapshot) = 'object'
  );

ALTER TABLE public.models
  ADD COLUMN allowed_operations TEXT[] NOT NULL DEFAULT '{}'::text[];

ALTER TABLE public.model_routes
  ADD COLUMN operations TEXT[] NOT NULL DEFAULT '{}'::text[],
  ADD COLUMN request_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN retry_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD COLUMN fallback_subsidy_policy JSONB NOT NULL DEFAULT '{}'::jsonb,
  ADD CONSTRAINT model_routes_request_policy_check CHECK (jsonb_typeof(request_policy) = 'object'),
  ADD CONSTRAINT model_routes_retry_policy_check CHECK (jsonb_typeof(retry_policy) = 'object'),
  ADD CONSTRAINT model_routes_fallback_subsidy_policy_check CHECK (
    jsonb_typeof(fallback_subsidy_policy) = 'object'
  );

ALTER TABLE public.wallets
  DROP CONSTRAINT wallets_currency_check,
  ADD CONSTRAINT wallets_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.wallet_grants
  DROP CONSTRAINT wallet_grants_currency_check,
  ADD CONSTRAINT wallet_grants_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.wallet_transactions
  DROP CONSTRAINT wallet_transactions_currency_check,
  ADD CONSTRAINT wallet_transactions_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.api_key_spend_buckets
  DROP CONSTRAINT api_key_spend_buckets_currency_check,
  ADD CONSTRAINT api_key_spend_buckets_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.usage_charges
  DROP CONSTRAINT usage_charges_currency_check,
  ADD CONSTRAINT usage_charges_customer_currency_fkey
    FOREIGN KEY (customer_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN supplier_currency TEXT NOT NULL DEFAULT 'USD'
    REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN supplier_cost_atoms BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN subsidy_atoms BIGINT NOT NULL DEFAULT 0,
  ADD COLUMN pricing_snapshot JSONB,
  ADD COLUMN member_user_id UUID,
  ADD COLUMN response_id TEXT,
  ADD CONSTRAINT usage_charges_supplier_cost_atoms_check CHECK (supplier_cost_atoms >= 0),
  ADD CONSTRAINT usage_charges_subsidy_atoms_check CHECK (subsidy_atoms >= 0),
  ADD CONSTRAINT usage_charges_pricing_snapshot_check CHECK (
    pricing_snapshot IS NULL OR jsonb_typeof(pricing_snapshot) = 'object'
  );

CREATE INDEX usage_charges_response_id_idx
  ON public.usage_charges (response_id)
  WHERE response_id IS NOT NULL;

ALTER TABLE public.usage_charges_archived_months
  DROP CONSTRAINT usage_charges_archived_months_currency_check,
  ADD CONSTRAINT usage_charges_archived_months_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.usage_daily_rollups
  DROP CONSTRAINT usage_daily_rollups_currency_check,
  ADD CONSTRAINT usage_daily_rollups_currency_fkey
    FOREIGN KEY (customer_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN subsidy_atoms BIGINT NOT NULL DEFAULT 0,
  ADD CONSTRAINT usage_daily_rollups_subsidy_atoms_check CHECK (subsidy_atoms >= 0);

ALTER TABLE public.plans
  DROP CONSTRAINT plans_currency_check,
  DROP CONSTRAINT plans_price_fiat_currency_check,
  ADD CONSTRAINT plans_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT plans_price_fiat_currency_fkey
    FOREIGN KEY (price_fiat_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.subscriptions
  DROP CONSTRAINT subscriptions_currency_check,
  ADD CONSTRAINT subscriptions_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.payment_orders
  DROP CONSTRAINT payment_orders_fiat_currency_check,
  DROP CONSTRAINT payment_orders_credit_currency_check,
  ADD CONSTRAINT payment_orders_fiat_currency_fkey
    FOREIGN KEY (fiat_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD CONSTRAINT payment_orders_credit_currency_fkey
    FOREIGN KEY (credit_currency) REFERENCES public.currencies(code) ON DELETE RESTRICT,
  ADD COLUMN fx_rate_version_id UUID REFERENCES public.fx_rate_versions(id) ON DELETE RESTRICT,
  ADD COLUMN fx_rate_snapshot TEXT;

ALTER TABLE public.invoices
  DROP CONSTRAINT invoices_currency_check,
  ADD CONSTRAINT invoices_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.redeem_codes
  DROP CONSTRAINT redeem_codes_currency_check,
  ADD CONSTRAINT redeem_codes_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

ALTER TABLE public.referral_rewards
  DROP CONSTRAINT referral_rewards_currency_check,
  ADD CONSTRAINT referral_rewards_currency_fkey
    FOREIGN KEY (currency) REFERENCES public.currencies(code) ON DELETE RESTRICT;

CREATE OR REPLACE FUNCTION public.lock_organization_settlement_currency() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
BEGIN
  IF NEW.settlement_currency IS DISTINCT FROM OLD.settlement_currency THEN
    PERFORM 1 FROM public.wallets WHERE organization_id = OLD.id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.wallet_transactions WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.payment_orders WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.subscriptions WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_charges WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.enterprise_member_allocations WHERE organization_id = OLD.id LIMIT 1)
    THEN
      RAISE EXCEPTION 'organizations.settlement_currency is locked'
        USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.wallets
    SET currency = NEW.settlement_currency,
        balance_version = balance_version + 1,
        updated_at = now()
    WHERE organization_id = OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

CREATE OR REPLACE FUNCTION public.drop_archived_usage_charges_month(
  p_month date,
  p_expected_database text,
  p_exported_at timestamp with time zone,
  p_manifest_sha256 text,
  p_currency_aggregates jsonb
) RETURNS jsonb
  LANGUAGE plpgsql
  SECURITY DEFINER
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_cur_month date := date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date;
  v_next_month_date date;
  v_part text;
  v_part_oid regclass;
  v_month_end timestamptz;
  v_grace_cutoff timestamptz;
  v_bad_expected boolean := false;
  v_agg_mismatch boolean := false;
  v_rollup_drift boolean := false;
  v_live_aggregates jsonb := '[]'::jsonb;
  v_total_rows bigint := 0;
BEGIN
  IF p_month IS NULL OR p_month <> date_trunc('month', p_month::timestamp)::date THEN
    RAISE EXCEPTION 'Archive drop requires the first day of a UTC month'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_month >= v_cur_month THEN
    RAISE EXCEPTION 'Only strictly past UTC months may be dropped from usage_charges'
      USING ERRCODE = 'P0422';
  END IF;

  v_next_month_date := (p_month + INTERVAL '1 month')::date;
  v_month_end := v_next_month_date::timestamp AT TIME ZONE 'UTC';
  v_grace_cutoff := v_month_end + INTERVAL '60 seconds';

  IF clock_timestamp() < v_grace_cutoff THEN
    RAISE EXCEPTION 'UTC month % is still within the 60-second post-close settlement grace window',
      to_char(p_month, 'YYYY-MM')
      USING ERRCODE = 'P0422';
  END IF;

  IF p_expected_database IS NULL OR p_expected_database <> current_database() THEN
    RAISE EXCEPTION 'Archive manifest database % does not match current database %',
      p_expected_database, current_database()
      USING ERRCODE = 'P0409';
  END IF;

  IF p_exported_at IS NULL OR p_exported_at < v_month_end OR p_exported_at < v_grace_cutoff THEN
    RAISE EXCEPTION 'Archive manifest was exported before the UTC month closed cleanly'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_manifest_sha256 IS NULL
    OR char_length(p_manifest_sha256) <> 64
    OR ltrim(p_manifest_sha256, '0123456789abcdef') <> ''
  THEN
    RAISE EXCEPTION 'Invalid archive manifest SHA-256 digest'
      USING ERRCODE = 'P0422';
  END IF;

  IF p_currency_aggregates IS NULL OR jsonb_typeof(p_currency_aggregates) <> 'array' THEN
    RAISE EXCEPTION 'Archive drop requires a JSON array of per-currency aggregates'
      USING ERRCODE = 'P0422';
  END IF;

  SELECT (
    EXISTS (
      SELECT 1
      FROM jsonb_to_recordset(p_currency_aggregates) AS x(currency text)
      WHERE x.currency IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.currencies c WHERE c.code = x.currency)
    )
    OR (
      SELECT count(*) <> count(DISTINCT x.currency)
      FROM jsonb_to_recordset(p_currency_aggregates) AS x(currency text)
    )
  ) INTO v_bad_expected;
  IF v_bad_expected THEN
    RAISE EXCEPTION 'Invalid or duplicate currencies in archive aggregates'
      USING ERRCODE = 'P0422';
  END IF;

  PERFORM pg_advisory_xact_lock(88421009);
  LOCK TABLE public.usage_charges IN ACCESS EXCLUSIVE MODE;

  v_part := 'usage_charges_' || to_char(p_month, 'YYYYMM');
  v_part_oid := to_regclass('public.' || v_part);
  IF v_part_oid IS NULL OR NOT EXISTS (
    SELECT 1
    FROM pg_catalog.pg_inherits
    WHERE inhrelid = v_part_oid
      AND inhparent = 'public.usage_charges'::regclass
  ) THEN
    RETURN jsonb_build_object(
      'dropped', false,
      'partition', v_part,
      'month', to_char(p_month, 'YYYY-MM'),
      'reason', 'partition_not_attached'
    );
  END IF;

  EXECUTE format(
    'WITH live_agg AS (
       SELECT
         customer_currency AS currency,
         count(*)::bigint AS charge_rows,
         coalesce(sum(customer_cost_atoms), 0)::bigint AS total_customer_cost_atoms,
         coalesce(sum(sub_deducted_atoms), 0)::bigint AS total_sub_deducted_atoms,
         coalesce(sum(grant_deducted_atoms), 0)::bigint AS total_grant_deducted_atoms,
         coalesce(sum(cash_deducted_atoms), 0)::bigint AS total_cash_deducted_atoms,
         coalesce(sum(refunded_atoms), 0)::bigint AS total_refunded_atoms,
         coalesce(sum(supplier_cost_usd_atoms), 0)::bigint AS total_supplier_cost_usd_atoms
       FROM public.%I
       GROUP BY customer_currency
     ), expected_agg AS (
       SELECT
         x.currency,
         x.charge_rows,
         x.total_customer_cost_atoms,
         x.total_sub_deducted_atoms,
         x.total_grant_deducted_atoms,
         x.total_cash_deducted_atoms,
         x.total_refunded_atoms,
         x.total_supplier_cost_usd_atoms
       FROM jsonb_to_recordset($1) AS x(
         currency text,
         charge_rows bigint,
         total_customer_cost_atoms bigint,
         total_sub_deducted_atoms bigint,
         total_grant_deducted_atoms bigint,
         total_cash_deducted_atoms bigint,
         total_refunded_atoms bigint,
         total_supplier_cost_usd_atoms bigint
       )
     )
     SELECT
       EXISTS (
         SELECT 1
         FROM live_agg l
         FULL OUTER JOIN expected_agg e ON l.currency = e.currency
         WHERE l.currency IS NULL
            OR e.currency IS NULL
            OR l.charge_rows IS DISTINCT FROM e.charge_rows
            OR l.total_customer_cost_atoms IS DISTINCT FROM e.total_customer_cost_atoms
            OR l.total_sub_deducted_atoms IS DISTINCT FROM e.total_sub_deducted_atoms
            OR l.total_grant_deducted_atoms IS DISTINCT FROM e.total_grant_deducted_atoms
            OR l.total_cash_deducted_atoms IS DISTINCT FROM e.total_cash_deducted_atoms
            OR l.total_refunded_atoms IS DISTINCT FROM e.total_refunded_atoms
            OR l.total_supplier_cost_usd_atoms IS DISTINCT FROM e.total_supplier_cost_usd_atoms
       ),
       coalesce(
         (
           SELECT jsonb_agg(
             jsonb_build_object(
               ''currency'', l.currency,
               ''charge_rows'', l.charge_rows,
               ''total_customer_cost_atoms'', l.total_customer_cost_atoms::text,
               ''total_sub_deducted_atoms'', l.total_sub_deducted_atoms::text,
               ''total_grant_deducted_atoms'', l.total_grant_deducted_atoms::text,
               ''total_cash_deducted_atoms'', l.total_cash_deducted_atoms::text,
               ''total_refunded_atoms'', l.total_refunded_atoms::text,
               ''total_supplier_cost_usd_atoms'', l.total_supplier_cost_usd_atoms::text
             )
             ORDER BY l.currency
           )
           FROM live_agg l
         ),
         ''[]''::jsonb
       ),
       coalesce((SELECT sum(l.charge_rows)::bigint FROM live_agg l), 0)',
    v_part
  ) INTO v_agg_mismatch, v_live_aggregates, v_total_rows USING p_currency_aggregates;

  IF v_agg_mismatch THEN
    RAISE EXCEPTION 'Archive manifest aggregates do not match live partition %', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format(
    'WITH live_rollup AS (
       SELECT
         (created_at AT TIME ZONE ''UTC'')::date AS day,
         organization_id,
         coalesce(api_key_id, ''00000000-0000-0000-0000-000000000000''::uuid) AS api_key_id,
         model_id,
         coalesce(channel_id, ''00000000-0000-0000-0000-000000000000''::uuid) AS channel_id,
         customer_currency,
         count(*)::bigint AS request_count,
         count(*) FILTER (WHERE status = ''ERROR'')::bigint AS error_count,
         coalesce(sum(input_tokens), 0)::bigint AS input_tokens,
         coalesce(sum(output_tokens), 0)::bigint AS output_tokens,
         coalesce(sum(cache_read_tokens), 0)::bigint AS cache_read_tokens,
         coalesce(sum(reasoning_tokens), 0)::bigint AS reasoning_tokens,
         coalesce(sum(customer_cost_atoms), 0)::bigint AS customer_cost_atoms,
         coalesce(sum(refunded_atoms), 0)::bigint AS refunded_atoms,
         coalesce(sum(supplier_cost_usd_atoms), 0)::bigint AS supplier_cost_usd_atoms,
         coalesce(sum(subsidy_atoms), 0)::bigint AS subsidy_atoms
       FROM public.%I
       GROUP BY 1, 2, 3, 4, 5, 6
     ), stored_rollup AS (
       SELECT
         day,
         organization_id,
         api_key_id,
         model_id,
         channel_id,
         customer_currency,
         request_count,
         error_count,
         input_tokens,
         output_tokens,
         cache_read_tokens,
         reasoning_tokens,
         customer_cost_atoms,
         refunded_atoms,
         supplier_cost_usd_atoms,
         subsidy_atoms
       FROM public.usage_daily_rollups
       WHERE day >= $1 AND day < $2
     )
     SELECT EXISTS (
       SELECT 1
       FROM live_rollup l
       FULL OUTER JOIN stored_rollup s
         ON l.day = s.day
        AND l.organization_id = s.organization_id
        AND l.api_key_id = s.api_key_id
        AND l.model_id = s.model_id
        AND l.channel_id = s.channel_id
        AND l.customer_currency = s.customer_currency
       WHERE l.day IS NULL
          OR s.day IS NULL
          OR l.request_count <> s.request_count
          OR l.error_count <> s.error_count
          OR l.input_tokens <> s.input_tokens
          OR l.output_tokens <> s.output_tokens
          OR l.cache_read_tokens <> s.cache_read_tokens
          OR l.reasoning_tokens <> s.reasoning_tokens
          OR l.customer_cost_atoms <> s.customer_cost_atoms
          OR l.refunded_atoms <> s.refunded_atoms
          OR l.supplier_cost_usd_atoms <> s.supplier_cost_usd_atoms
          OR l.subsidy_atoms <> s.subsidy_atoms
     )',
    v_part
  ) INTO v_rollup_drift USING p_month, v_next_month_date;

  IF v_rollup_drift THEN
    RAISE EXCEPTION 'Cannot drop % while usage_daily_rollups has drift against live partition', v_part
      USING ERRCODE = 'P0409';
  END IF;

  EXECUTE format('ALTER TABLE public.usage_charges DETACH PARTITION public.%I', v_part);
  EXECUTE format('DROP TABLE public.%I', v_part);

  IF jsonb_array_length(v_live_aggregates) = 0 THEN
    INSERT INTO public.usage_charges_archived_months (
      month_start, currency, month_end, charge_rows,
      total_customer_cost_atoms, total_sub_deducted_atoms, total_grant_deducted_atoms,
      total_cash_deducted_atoms, total_refunded_atoms, total_supplier_cost_usd_atoms,
      manifest_sha256
    ) VALUES (
      p_month, 'USD', v_month_end, 0, 0, 0, 0, 0, 0, 0, p_manifest_sha256
    );
  ELSE
    INSERT INTO public.usage_charges_archived_months (
      month_start, currency, month_end, charge_rows,
      total_customer_cost_atoms, total_sub_deducted_atoms, total_grant_deducted_atoms,
      total_cash_deducted_atoms, total_refunded_atoms, total_supplier_cost_usd_atoms,
      manifest_sha256
    )
    SELECT
      p_month, x.currency, v_month_end, x.charge_rows,
      x.total_customer_cost_atoms, x.total_sub_deducted_atoms, x.total_grant_deducted_atoms,
      x.total_cash_deducted_atoms, x.total_refunded_atoms, x.total_supplier_cost_usd_atoms,
      p_manifest_sha256
    FROM jsonb_to_recordset(v_live_aggregates) AS x(
      currency text,
      charge_rows bigint,
      total_customer_cost_atoms bigint,
      total_sub_deducted_atoms bigint,
      total_grant_deducted_atoms bigint,
      total_cash_deducted_atoms bigint,
      total_refunded_atoms bigint,
      total_supplier_cost_usd_atoms bigint
    );
  END IF;

  RETURN jsonb_build_object(
    'dropped', true,
    'partition', v_part,
    'month', to_char(p_month, 'YYYY-MM'),
    'charge_rows', v_total_rows,
    'currencies', v_live_aggregates
  );
END;
$$;

CREATE OR REPLACE FUNCTION public.enforce_payment_order_credit_currency() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
DECLARE
  v_settlement_currency text;
BEGIN
  SELECT settlement_currency
  INTO v_settlement_currency
  FROM public.organizations
  WHERE id = NEW.organization_id;

  IF v_settlement_currency IS NOT NULL AND NEW.credit_currency IS DISTINCT FROM v_settlement_currency THEN
    RAISE EXCEPTION 'payment_orders.credit_currency (%) must match organization settlement_currency (%)',
      NEW.credit_currency, v_settlement_currency
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER payment_orders_enforce_credit_currency
  BEFORE INSERT ON public.payment_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_payment_order_credit_currency();

DROP TABLE public.pricing_catalog;
