CREATE TEMP TABLE provider_presets (old_id uuid, id uuid, name text, version text, digest text, config jsonb) ON COMMIT DROP;

INSERT INTO provider_presets VALUES
  ('db2b9ec8-ec60-5fca-8a06-5890e0070e8d', '222fe9fb-d303-5f5b-8475-8250f7e636c8', 'gemini', 'builtin:1.1.0', '222fe9fbd303ff5ba4758250f7e636c8981322822f275a3403f5e27e4dfa36ab', '{"base_dialect":"gemini","usage_dialect":"gemini","stream_framing":"sse","auth":{"scheme":"header","header_name":"x-goog-api-key"},"model_field":null,"stream_field":null,"endpoints":{"default":{"path":"/v1beta/models/${encoded_model}:generateContent","stream_path":"/v1beta/models/${encoded_model}:streamGenerateContent","stream_query":{"alt":"sse"}}}}'),
  ('159bb4c4-6295-5883-8919-ca9409afc47b', '6850d0bf-7f2a-5f7f-88cb-1a7c4cbb854e', 'vertex', 'builtin:1.1.0', '6850d0bf7f2a4f7fc8cb1a7c4cbb854efdfe9b780082b6aa2e11ffe17d46b00c', '{"base_dialect":"gemini","usage_dialect":"gemini","stream_framing":"sse","auth":{"scheme":"gcp_vertex_oauth"},"model_field":null,"stream_field":null,"endpoints":{"default":{"path":"/models/${encoded_model}:generateContent","stream_path":"/models/${encoded_model}:streamGenerateContent","stream_query":{"alt":"sse"}}}}'),
  ('3a663e13-dc03-5610-84cf-f3183e22f0c3', '9a785c81-d569-5e03-8731-2813ee7cbdd6', 'deepseek', 'builtin:1.1.0', '9a785c81d5692e0327312813ee7cbdd6b16e58175fa688814f639fa6809cef75', '{"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"}}}'),
  ('1f6add9d-08fb-5ed2-8da3-fa160682728c', 'b2bf40f9-597a-5ccd-802a-f18be75d82d8', 'minimax', 'builtin:1.1.0', 'b2bf40f9597a5ccd702af18be75d82d8453b50423a003f68bc0a11180998853c', '{"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":false,"reasoning_field":"reasoning_content","request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"},{"op":"clamp","path":"temperature","min":0.01,"max":1}],"error_rules":[{"when_http_status":[200],"path":"base_resp.status_code","equals":1002,"retry_kind":"rate_limit","message_path":"base_resp.status_msg"},{"when_http_status":[200],"path":"base_resp.status_code","in":[1004,1008],"retry_kind":"auth_error","message_path":"base_resp.status_msg"},{"when_http_status":[200],"path":"base_resp.status_code","in":[1000,1001,2013],"retry_kind":"retryable","message_path":"base_resp.status_msg"}],"endpoints":{"chat":{"path":"/v1/text/chatcompletion_v2"},"embeddings":{"path":"/v1/embeddings"},"default":{"path":"/v1/text/chatcompletion_v2"}}}');

CREATE TEMP TABLE gemini_profiles (profiles jsonb) ON COMMIT DROP;

INSERT INTO gemini_profiles
SELECT jsonb_object_agg(alias.name, source.profile)
FROM (VALUES
    (ARRAY['gemini-3-pro-preview'], '{"reasoning":{"kind":"level","values":["low","high"]}}'::jsonb),
    (ARRAY['gemini-3-flash-preview', 'gemini-3.1-flash-lite', 'gemini-3.5-flash', 'gemini-3.5-flash-lite', 'gemini-3.6-flash'], '{"reasoning":{"kind":"level","values":["minimal","low","medium","high"]}}'::jsonb),
    (ARRAY['gemini-3.1-pro-preview', 'gemini-3.7-flash', 'gemini-3.8-flash'], '{"reasoning":{"kind":"level","values":["low","medium","high"]}}'::jsonb),
    (ARRAY['gemini-4-carbon', 'gemini-4-argon'], '{"reasoning":{"kind":"level","values":["low","medium","high"]},"parameters":{"gemini":{"blocked_parameters":["generationConfig.thinkingConfig.thinkingBudget","generationConfig.thinkingConfig.thinking_budget","generationConfig.thinking_config.thinkingBudget","generationConfig.thinking_config.thinking_budget","generation_config.thinkingConfig.thinkingBudget","generation_config.thinkingConfig.thinking_budget","generation_config.thinking_config.thinkingBudget","generation_config.thinking_config.thinking_budget"]}}}'::jsonb),
    (ARRAY['gemini-4-neon', 'gemini-4-hydrogen'], '{"reasoning":{"kind":"level","values":["low","medium","high","xhigh"]},"parameters":{"gemini":{"blocked_parameters":["generationConfig.thinkingConfig.thinkingBudget","generationConfig.thinkingConfig.thinking_budget","generationConfig.thinking_config.thinkingBudget","generationConfig.thinking_config.thinking_budget","generation_config.thinkingConfig.thinkingBudget","generation_config.thinkingConfig.thinking_budget","generation_config.thinking_config.thinkingBudget","generation_config.thinking_config.thinking_budget"]}}}'::jsonb),
    (ARRAY['gemini-2.5-flash'], '{"reasoning":{"kind":"budget","minimum":1,"can_disable":true,"budgets":{"low":1024,"medium":2048,"high":4096}},"parameters":{"gemini":{"parameter_ranges":{"generationConfig.thinkingConfig.thinkingBudget":{"maximum":24576},"generationConfig.thinkingConfig.thinking_budget":{"maximum":24576},"generationConfig.thinking_config.thinkingBudget":{"maximum":24576},"generationConfig.thinking_config.thinking_budget":{"maximum":24576},"generation_config.thinkingConfig.thinkingBudget":{"maximum":24576},"generation_config.thinkingConfig.thinking_budget":{"maximum":24576},"generation_config.thinking_config.thinkingBudget":{"maximum":24576},"generation_config.thinking_config.thinking_budget":{"maximum":24576}}}}}'::jsonb),
    (ARRAY['gemini-2.5-flash-lite'], '{"reasoning":{"kind":"budget","minimum":512,"can_disable":true,"budgets":{"low":1024,"medium":2048,"high":4096}},"parameters":{"gemini":{"parameter_ranges":{"generationConfig.thinkingConfig.thinkingBudget":{"maximum":24576},"generationConfig.thinkingConfig.thinking_budget":{"maximum":24576},"generationConfig.thinking_config.thinkingBudget":{"maximum":24576},"generationConfig.thinking_config.thinking_budget":{"maximum":24576},"generation_config.thinkingConfig.thinkingBudget":{"maximum":24576},"generation_config.thinkingConfig.thinking_budget":{"maximum":24576},"generation_config.thinking_config.thinkingBudget":{"maximum":24576},"generation_config.thinking_config.thinking_budget":{"maximum":24576}}}}}'::jsonb),
    (ARRAY['gemini-2.5-pro'], '{"reasoning":{"kind":"budget","minimum":128,"can_disable":false,"budgets":{"low":1024,"medium":2048,"high":4096}},"parameters":{"gemini":{"parameter_ranges":{"generationConfig.thinkingConfig.thinkingBudget":{"maximum":32768},"generationConfig.thinkingConfig.thinking_budget":{"maximum":32768},"generationConfig.thinking_config.thinkingBudget":{"maximum":32768},"generationConfig.thinking_config.thinking_budget":{"maximum":32768},"generation_config.thinkingConfig.thinkingBudget":{"maximum":32768},"generation_config.thinkingConfig.thinking_budget":{"maximum":32768},"generation_config.thinking_config.thinkingBudget":{"maximum":32768},"generation_config.thinking_config.thinking_budget":{"maximum":32768}}}}}'::jsonb)
) AS source(models, profile)
CROSS JOIN LATERAL unnest(source.models) AS model(name)
CROSS JOIN LATERAL (VALUES (model.name), ('models/' || model.name)) AS alias(name);

CREATE FUNCTION pg_temp.explicit_cache_partition(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN NOT configuration ? 'usage_cache_partition'
    AND configuration->'usage_aliases' @> '[{"source_path":"usage.prompt_cache_hit_tokens","target":"cached_input_tokens"}]'
  THEN configuration || '{"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"}}'::jsonb
  ELSE configuration END
$$;

CREATE FUNCTION pg_temp.explicit_reasoning_budget(profile jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN profile#>>'{reasoning,kind}' = 'budget'
    AND jsonb_typeof(profile#>'{reasoning,minimum}') = 'number'
  THEN jsonb_set(profile, '{reasoning,budgets}',
    COALESCE((
      SELECT jsonb_object_agg(effort, tokens)
      FROM (VALUES ('low', 1024), ('medium', 2048), ('high', 4096)) AS defaults(effort, tokens)
      WHERE tokens >= (profile#>>'{reasoning,minimum}')::numeric
    ), '{}'::jsonb) || COALESCE(profile#>'{reasoning,budgets}', '{}'::jsonb))
  ELSE profile END
$$;

CREATE FUNCTION pg_temp.explicit_model_budgets(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN jsonb_typeof(configuration->'model_profiles') = 'object'
  THEN jsonb_set(configuration, '{model_profiles}', COALESCE((
    SELECT jsonb_object_agg(model, pg_temp.explicit_reasoning_budget(profile))
    FROM jsonb_each(configuration->'model_profiles') AS declared(model, profile)
  ), '{}'::jsonb))
  ELSE configuration END
$$;

CREATE FUNCTION pg_temp.explicit_legacy_chat_endpoints(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN configuration->>'base_dialect' IN ('openai_chat', 'openai_responses')
    AND jsonb_typeof(configuration->'endpoints') = 'object'
  THEN jsonb_set(configuration, '{endpoints}', (
    SELECT COALESCE(jsonb_object_agg(operation, endpoint
      || CASE WHEN operation IN ('chat', 'responses', 'messages', 'gemini', 'default')
          AND NOT endpoint ? 'protocol'
          AND regexp_replace(endpoint->>'path', '[?#].*$', '') ~ '/chatcompletion_v2/?$'
        THEN '{"protocol":"chat"}'::jsonb ELSE '{}'::jsonb END
      || CASE WHEN operation IN ('chat', 'responses', 'messages', 'gemini', 'default')
          AND NOT endpoint ? 'stream_protocol'
          AND regexp_replace(endpoint->>'stream_path', '[?#].*$', '') ~ '/chatcompletion_v2/?$'
        THEN '{"stream_protocol":"chat"}'::jsonb ELSE '{}'::jsonb END
    ), '{}'::jsonb)
    FROM jsonb_each(configuration->'endpoints') AS source(operation, endpoint)
  ))
  ELSE configuration END
$$;

CREATE FUNCTION pg_temp.explicit_provider_paths(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN jsonb_typeof(configuration->'endpoints') = 'object'
  THEN jsonb_set(configuration, '{endpoints}', COALESCE((
    SELECT jsonb_object_agg(operation, endpoint
      || CASE WHEN strpos(endpoint->>'path', '${stream_action}') > 0
        THEN jsonb_build_object('path', replace(endpoint->>'path', '${stream_action}', 'generateContent'))
        ELSE '{}'::jsonb END
      || CASE WHEN strpos(COALESCE(endpoint->>'stream_path', endpoint->>'path'), '${stream_action}') > 0
        THEN jsonb_build_object('stream_path', replace(COALESCE(endpoint->>'stream_path', endpoint->>'path'),
          '${stream_action}', 'streamGenerateContent'))
        ELSE '{}'::jsonb END
      || CASE WHEN NOT endpoint ? 'stream_path' AND NOT endpoint ? 'stream_protocol'
          AND endpoint ? 'protocol' AND strpos(endpoint->>'path', '${stream_action}') > 0
        THEN jsonb_build_object('stream_protocol', endpoint->'protocol')
        ELSE '{}'::jsonb END
    )
    FROM jsonb_each(configuration->'endpoints') AS source(operation, endpoint)
  ), '{}'::jsonb))
  ELSE configuration END
$$;

CREATE TABLE public.provider_revision_replacements (
  old_id uuid PRIMARY KEY REFERENCES public.plugins(id),
  new_id uuid NOT NULL UNIQUE REFERENCES public.plugins(id)
);

INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
SELECT preset.id, preset.name, available.version, preset.digest,
  preset.config || CASE WHEN preset.config->>'base_dialect' = 'gemini'
    THEN jsonb_build_object('model_profiles', gemini_profiles.profiles) ELSE '{}'::jsonb END,
  'PROVIDER', 'DECLARATIVE', true, COALESCE(previous.enabled, true), 'epoch'
FROM provider_presets preset
CROSS JOIN gemini_profiles
LEFT JOIN public.plugins previous ON previous.id = preset.old_id
CROSS JOIN LATERAL (
  SELECT CASE WHEN suffix = 0 THEN preset.version ELSE preset.version || '+' || suffix END AS version
  FROM generate_series(0, (SELECT count(*) FROM public.plugins WHERE name = preset.name)) AS suffix
  WHERE NOT EXISTS (
    SELECT 1 FROM public.plugins
    WHERE name = preset.name AND version = CASE WHEN suffix = 0
      THEN preset.version ELSE preset.version || '+' || suffix END
  )
  ORDER BY suffix
  LIMIT 1
) available;

INSERT INTO public.provider_revision_replacements (old_id, new_id)
SELECT preset.old_id, preset.id
FROM provider_presets preset JOIN public.plugins previous ON previous.id = preset.old_id;

WITH legacy AS MATERIALIZED (
  SELECT plugin.*,
    provider_config->>'base_dialect' = 'gemini' AS needs_models,
    kind = 'DECLARATIVE'
      AND provider_config->>'usage_dialect' = 'openai'
      AND pg_temp.explicit_cache_partition(provider_config) IS DISTINCT FROM provider_config AS needs_cache,
    kind = 'DECLARATIVE'
      AND pg_temp.explicit_legacy_chat_endpoints(provider_config) IS DISTINCT FROM provider_config AS needs_protocol,
    kind = 'DECLARATIVE'
      AND pg_temp.explicit_provider_paths(provider_config) IS DISTINCT FROM provider_config AS needs_paths,
    pg_temp.explicit_model_budgets(provider_config) IS DISTINCT FROM provider_config AS needs_budgets,
    kind = 'DECLARATIVE' AND provider_config->>'base_dialect' = 'openai_chat'
      AND NOT provider_config ? 'reasoning_field'
      AND provider_config->'error_rules' @> '[{"path":"base_resp.status_code","message_path":"base_resp.status_msg","equals":1002}]' AS needs_reasoning,
    jsonb_typeof(provider_config->'async_task_config') = 'object'
      AND provider_config#>>'{async_task_config,error_code_path}' IS NULL
      AND provider_config->'error_rules' @> '[{"path":"base_resp.status_code","message_path":"base_resp.status_msg","equals":1002}]' AS needs_task_code,
    provider_config#>>'{auth,scheme}' = 'azure_key'
      AND provider_config#>>'{auth,default_api_version}' IS NULL AS needs_version
  FROM public.plugins plugin
  WHERE capability = 'PROVIDER' AND NOT builtin AND provider_config IS NOT NULL
), configuration AS MATERIALIZED (
  SELECT legacy.*, gen_random_uuid() AS replacement_id,
    pg_temp.explicit_model_budgets(
      CASE
        WHEN needs_paths THEN pg_temp.explicit_legacy_chat_endpoints(pg_temp.explicit_provider_paths(provider_config))
        WHEN needs_protocol THEN pg_temp.explicit_legacy_chat_endpoints(provider_config)
        ELSE provider_config
      END
    || CASE WHEN needs_cache THEN jsonb_build_object('usage_cache_partition',
      pg_temp.explicit_cache_partition(provider_config)->'usage_cache_partition') ELSE '{}'::jsonb END
    || CASE WHEN needs_models THEN jsonb_build_object('model_profiles',
      COALESCE(provider_config->'model_profiles', '{}'::jsonb) || (
        SELECT jsonb_object_agg(model, jsonb_strip_nulls(jsonb_build_object(
          'reasoning', COALESCE(declared.exact->'reasoning', declared.fallback->'reasoning', profile->'reasoning'),
          'parameters', NULLIF(COALESCE(profile->'parameters', '{}'::jsonb)
            || COALESCE(declared.fallback->'parameters', '{}'::jsonb)
            || COALESCE(declared.exact->'parameters', '{}'::jsonb), '{}'::jsonb),
          'conditional_parameters', NULLIF(COALESCE(profile->'conditional_parameters', '{}'::jsonb)
            || COALESCE(declared.fallback->'conditional_parameters', '{}'::jsonb)
            || COALESCE(declared.exact->'conditional_parameters', '{}'::jsonb), '{}'::jsonb)
        )))
        FROM jsonb_each(gemini_profiles.profiles) AS model_profile(model, profile)
        CROSS JOIN LATERAL (
          SELECT provider_config#>'{model_profiles,*}' AS fallback,
            provider_config->'model_profiles'->model AS exact
        ) declared
      )) ELSE '{}'::jsonb END)
    || CASE WHEN needs_reasoning THEN '{"reasoning_field":"reasoning_content"}'::jsonb ELSE '{}'::jsonb END
    || CASE WHEN needs_task_code THEN jsonb_build_object('async_task_config',
      provider_config->'async_task_config' || '{"error_code_path":"base_resp.status_code"}'::jsonb)
      ELSE '{}'::jsonb END
    || CASE WHEN needs_version THEN jsonb_build_object('auth',
      provider_config->'auth' || '{"default_api_version":"2024-10-21"}'::jsonb)
      ELSE '{}'::jsonb END AS replacement_config
  FROM legacy CROSS JOIN gemini_profiles
  WHERE needs_models OR needs_cache OR needs_protocol OR needs_paths OR needs_version
    OR needs_budgets OR needs_reasoning OR needs_task_code
), installed AS (
  INSERT INTO public.plugins (
    id, name, version, digest, capability, kind, wasm_bytes, provider_config,
    signature, signing_key_id, manifest, enabled, builtin, created_at
  )
  SELECT replacement_id, name, 'migration:provider:' || replacement_id::text,
    CASE WHEN kind = 'WASM' THEN digest ELSE encode(sha256(convert_to(replacement_config::text, 'UTF8')), 'hex') END,
    capability, kind, wasm_bytes, replacement_config,
    CASE WHEN kind = 'WASM' THEN signature END,
    CASE WHEN kind = 'WASM' THEN signing_key_id END,
    manifest, enabled, false, created_at
  FROM configuration
  RETURNING id
)
INSERT INTO public.provider_revision_replacements (old_id, new_id)
SELECT config.id, installed.id
FROM configuration config JOIN installed ON installed.id = config.replacement_id;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch, created_at)
SELECT replacements.new_id, revoked.actor, revoked.reason, revoked.config_epoch, revoked.created_at
FROM public.provider_revision_replacements replacements
JOIN public.plugin_revocations revoked ON revoked.plugin_id = replacements.old_id;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
SELECT replacements.old_id, 'schema-migration', 'Replaced by an explicit Provider revision', epoch.version + 1
FROM public.provider_revision_replacements replacements
JOIN public.plugins previous ON previous.id = replacements.old_id
CROSS JOIN public.config_epoch epoch
WHERE epoch.id = 1
ON CONFLICT (plugin_id) DO NOTHING;

UPDATE public.plugins plugin SET enabled = false
FROM public.provider_revision_replacements replacements
WHERE plugin.id = replacements.old_id AND plugin.enabled;

UPDATE public.async_tasks task SET provider_plugin_id = replacements.new_id
FROM public.provider_revision_replacements replacements
WHERE task.provider_plugin_id = replacements.old_id
  AND task.status IN ('QUEUED', 'PROCESSING');

CREATE FUNCTION pg_temp.explicit_override_paths(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT CASE WHEN jsonb_typeof(configuration->'path_override') = 'string'
    AND strpos(configuration->>'path_override', '${stream_action}') > 0
  THEN jsonb_set(configuration, '{path_override}', jsonb_build_object(
    'path', replace(configuration->>'path_override', '${stream_action}', 'generateContent'),
    'stream_path', replace(configuration->>'path_override', '${stream_action}', 'streamGenerateContent')
  ))
  ELSE configuration END
$$;

CREATE FUNCTION pg_temp.explicit_adapter_overrides(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT pg_temp.explicit_override_paths(pg_temp.explicit_cache_partition(configuration))
    || CASE WHEN configuration ? 'model_profile'
       THEN jsonb_build_object('model_profile', pg_temp.explicit_reasoning_budget(configuration->'model_profile'))
       ELSE '{}'::jsonb END
    || CASE WHEN NOT configuration ? 'upstream_protocol'
       AND regexp_replace(configuration->>'path_override', '[?#].*$', '') ~ '/chatcompletion_v2/?$'
       THEN '{"upstream_protocol":{"protocol":"chat","declarative_base_dialects":["openai_chat","openai_responses"]}}'::jsonb ELSE '{}'::jsonb END
$$;

WITH routes_updated AS (
  UPDATE public.routes route SET adapter_overrides = pg_temp.explicit_adapter_overrides(adapter_overrides)
  WHERE pg_temp.explicit_adapter_overrides(adapter_overrides) IS DISTINCT FROM adapter_overrides
  RETURNING route.id
), channel_configs AS (
  SELECT source.id, COALESCE(replacements.new_id, source.provider_plugin_id) AS provider_plugin_id,
    pg_temp.explicit_adapter_overrides(source.adapter_config) AS adapter_config
  FROM public.channels source
  LEFT JOIN public.provider_revision_replacements replacements ON source.provider_plugin_id = replacements.old_id
), revised AS (
  UPDATE public.channels channel SET provider_plugin_id = channel_configs.provider_plugin_id,
    adapter_config = channel_configs.adapter_config,
    config_revision = channel.config_revision + 1, updated_at = now()
  FROM channel_configs
  WHERE channel.id = channel_configs.id
    AND (channel.provider_plugin_id IS DISTINCT FROM channel_configs.provider_plugin_id
      OR channel.adapter_config IS DISTINCT FROM channel_configs.adapter_config)
  RETURNING channel.id, channel.provider_plugin_id, channel.config_revision
), batched AS (
  SELECT id, provider_plugin_id, config_revision,
    (row_number() OVER (ORDER BY id) - 1) / 50 AS batch
  FROM revised
), events AS (
  INSERT INTO public.outbox_events (event_id, kind, payload)
  SELECT gen_random_uuid(), 'catalog.channel_bindings_changed',
    jsonb_build_object('bindings', jsonb_agg(to_jsonb(batched) - 'batch' ORDER BY id))
  FROM batched GROUP BY batch ORDER BY batch
  RETURNING 1
)
UPDATE public.config_epoch SET version = version + 1, updated_at = now()
WHERE id = 1 AND (EXISTS (SELECT 1 FROM events) OR EXISTS (SELECT 1 FROM public.provider_revision_replacements)
  OR EXISTS (SELECT 1 FROM routes_updated));
