DO $$
DECLARE occupied_id uuid;
BEGIN
  SELECT id INTO occupied_id
  FROM public.plugins
  WHERE id IN (
    'c95b898e-6927-5786-8e89-017582614b31'::uuid,
    '6506c7fb-b290-55f0-855c-0aca2f10f677'::uuid
  )
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Reserved builtin Provider identifier % is already occupied', occupied_id
      USING ERRCODE = '23505';
  END IF;
END;
$$;

CREATE FUNCTION pg_temp.declarative_media_rules() RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT $rules$[
    {
      "match": {"operation": "speech", "string_fields": ["input"], "absent": ["text", "voice_setting"]},
      "body_transforms": [
        {
          "op": "map_value",
          "from": "voice",
          "to": "voice_setting.voice_id",
          "case_insensitive": true,
          "fallback": "source",
          "default": "male-qn-qingse",
          "overwrite": false,
          "map": {
            "alloy": "male-qn-qingse",
            "echo": "male-qn-jingying",
            "fable": "female-yujie",
            "onyx": "male-qn-badao",
            "nova": "female-shaonv",
            "shimmer": "female-tianmei",
            "ash": "male-qn-qingse",
            "coral": "female-shaonv",
            "sage": "female-yujie"
          }
        },
        {"op": "clamp", "path": "speed", "to": "voice_setting.speed", "min": 0.5, "max": 2, "default": 1, "overwrite": false},
        {"op": "set_default", "path": "voice_setting.vol", "value": 1},
        {"op": "set_default", "path": "voice_setting.pitch", "value": 0}
      ]
    },
    {
      "match": {"operation": "speech", "string_fields": ["input"], "absent": ["text"]},
      "body_transforms": [
        {"op": "set_default", "path": "audio_setting.sample_rate", "value": 32000},
        {"op": "set_default", "path": "audio_setting.bitrate", "value": 128000},
        {"op": "set_default", "path": "audio_setting.channel", "value": 1},
        {"op": "move_to", "from": "input", "to": "text", "overwrite": false},
        {"op": "drop", "path": "voice"},
        {"op": "drop", "path": "response_format"},
        {"op": "drop", "path": "speed"},
        {"op": "drop", "path": "instructions"}
      ]
    },
    {
      "match": {"operation": "videos", "string_fields": ["prompt"], "absent": ["content"]},
      "body_transforms": [
        {
          "op": "build_array",
          "to": "content",
          "overwrite": false,
          "items": [
            {"from": "prompt", "template": {"type": "text"}, "value_path": "text"},
            {"from": "input_reference", "template": {"type": "image_url"}, "value_path": "image_url.url", "trim": true, "optional": true}
          ]
        },
        {"op": "drop", "path": "prompt"},
        {"op": "drop", "path": "input_reference"}
      ]
    },
    {
      "match": {"operation": "videos"},
      "body_transforms": [
        {"op": "coerce_integer", "from": "seconds", "to": "duration", "min": 1, "overwrite": false},
        {"op": "drop", "path": "seconds"},
        {
          "op": "map_value",
          "from": "size",
          "to": "ratio",
          "case_insensitive": true,
          "overwrite": false,
          "map": {
            "1280x720": "16:9",
            "1920x1080": "16:9",
            "1792x1024": "16:9",
            "720x1280": "9:16",
            "1080x1920": "9:16",
            "1024x1792": "9:16",
            "1024x1024": "1:1",
            "512x512": "1:1",
            "1024x768": "4:3",
            "768x1024": "3:4",
            "1680x720": "21:9"
          }
        },
        {"op": "drop", "path": "size"},
        {"op": "set_default", "path": "resolution", "value": "768P"}
      ]
    },
    {
      "match": {"operation": "videos", "absent": ["ratio"], "array_all": {"path": "content", "field": "type", "equals": "text"}},
      "body_transforms": [
        {"op": "set_default", "path": "ratio", "value": "16:9"}
      ]
    },
    {
      "match": {"operation": "videos", "absent": ["ratio", "content"]},
      "body_transforms": [
        {"op": "set_default", "path": "ratio", "value": "16:9"}
      ]
    },
    {
      "match": {"operation": "images", "string_fields": ["size"], "absent": ["aspect_ratio"]},
      "body_transforms": [
        {
          "op": "map_value",
          "from": "size",
          "to": "aspect_ratio",
          "case_insensitive": true,
          "overwrite": false,
          "map": {
            "1280x720": "16:9",
            "1920x1080": "16:9",
            "1792x1024": "16:9",
            "720x1280": "9:16",
            "1080x1920": "9:16",
            "1024x1792": "9:16",
            "1024x1024": "1:1",
            "512x512": "1:1",
            "1024x768": "4:3",
            "768x1024": "3:4",
            "1680x720": "21:9"
          }
        }
      ]
    }
  ]$rules$::jsonb
$$;

CREATE FUNCTION pg_temp.declarative_binary_response() RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  SELECT $bin${
    "operation": "speech",
    "when_request_strings": ["input"],
    "when_request_absent": ["text"],
    "data_path": "data.audio",
    "encoding": "hex",
    "request_format_path": "response_format",
    "default_format": "mp3",
    "upstream_format_path": "audio_setting.format",
    "upstream_encoding_path": "output_format",
    "reported_format_path": "extra_info.audio_format",
    "formats": {
      "mp3": "audio/mpeg",
      "wav": "audio/wav",
      "flac": "audio/flac",
      "pcm": "audio/pcm"
    }
  }$bin$::jsonb
$$;

CREATE FUNCTION pg_temp.migrate_provider_config(configuration jsonb) RETURNS jsonb
LANGUAGE sql IMMUTABLE
AS $$
  WITH media AS (
    SELECT CASE WHEN configuration->>'media_dialect' = 'minimax' THEN
      (configuration - 'media_dialect')
      || jsonb_build_object(
        'binary_response',
        COALESCE(configuration->'binary_response', pg_temp.declarative_binary_response()),
        'pricing_attribute_paths',
        '{"voice":"voice_setting.voice_id","response_format":"audio_setting.format","aspect_ratio":"ratio"}'::jsonb
          || COALESCE(configuration->'pricing_attribute_paths', '{}'::jsonb),
        'request_rules',
        pg_temp.declarative_media_rules() || COALESCE(configuration->'request_rules', '[]'::jsonb)
      )
    ELSE configuration END AS cfg
  )
  SELECT CASE
    WHEN (
        configuration->>'media_dialect' = 'minimax'
        OR COALESCE(cfg->'error_rules', '[]'::jsonb) @> '[{"path":"base_resp.status_code"}]'
        OR cfg->'error_diagnostics'->>'code_path' = 'base_resp.status_code'
        OR cfg->'async_task_config'->>'error_code_path' = 'base_resp.status_code'
      )
      AND (
        NOT cfg ? 'error_diagnostics'
        OR cfg->'error_diagnostics'->>'code_path' IS NULL
        OR cfg->'error_diagnostics'->>'code_path' = 'base_resp.status_code'
      )
    THEN cfg || jsonb_build_object(
      'error_diagnostics',
      '{"code_path":"base_resp.status_code","ok_values":[0,"0"]}'::jsonb
        || COALESCE(cfg->'error_diagnostics', '{}'::jsonb)
    )
    ELSE cfg
  END
  FROM media
$$;

CREATE TEMP TABLE builtin_provider_upgrades (
  old_id uuid,
  id uuid,
  name text,
  version text,
  digest text,
  config jsonb
) ON COMMIT DROP;

INSERT INTO builtin_provider_upgrades VALUES
  (
    'ea8798cd-7213-5910-8548-50e37b498d60'::uuid,
    'c95b898e-6927-5786-8e89-017582614b31'::uuid,
    'deepseek',
    'builtin:1.5.0',
    'c95b898e692717865e89017582614b31c54d3cfd7d5f85077c1acf00f4f65636',
    $deepseek${"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","text_input_controls":{"thinking":[null,{"type":"disabled"},{"type":"enabled"}]},"backfill_missing_reasoning_on_tool_turns":true,"messages_compat":{"envelope_field":"dsh_plugin_packages","effort_values":["low","high","max"],"prefix_reasoning_history":true},"model_profiles":{"deepseek-flash":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-chat":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-reasoner":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":false}}}},"request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"}}}$deepseek$::jsonb
  ),
  (
    'b2bf40f9-597a-5ccd-802a-f18be75d82d8'::uuid,
    '6506c7fb-b290-55f0-855c-0aca2f10f677'::uuid,
    'minimax',
    'builtin:1.2.0',
    '6506c7fbb290b5f0655c0aca2f10f677aa95d6c3a510669e49a39a908a7fd20b',
    $minimax${"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":false,"reasoning_field":"reasoning_content","request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"},{"op":"clamp","path":"temperature","min":0.01,"max":1}],"error_diagnostics":{"code_path":"base_resp.status_code","ok_values":[0,"0"]},"error_rules":[{"when_http_status":[200],"path":"base_resp.status_code","equals":1002,"retry_kind":"rate_limit","message_path":"base_resp.status_msg"},{"when_http_status":[200],"path":"base_resp.status_code","in":[1004,1008],"retry_kind":"auth_error","message_path":"base_resp.status_msg"},{"when_http_status":[200],"path":"base_resp.status_code","in":[1000,1001,2013],"retry_kind":"retryable","message_path":"base_resp.status_msg"}],"endpoints":{"chat":{"path":"/v1/text/chatcompletion_v2"},"embeddings":{"path":"/v1/embeddings"},"default":{"path":"/v1/text/chatcompletion_v2"}}}$minimax$::jsonb
  );

INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
SELECT preset.id, preset.name, available.version, preset.digest, preset.config,
  'PROVIDER', 'DECLARATIVE', true, COALESCE(previous.enabled, true), 'epoch'
FROM builtin_provider_upgrades preset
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
SELECT '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid, 'ea8798cd-7213-5910-8548-50e37b498d60'::uuid
WHERE EXISTS (SELECT 1 FROM public.plugins WHERE id = '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid)
  AND EXISTS (SELECT 1 FROM public.plugins WHERE id = 'ea8798cd-7213-5910-8548-50e37b498d60'::uuid)
ON CONFLICT DO NOTHING;

INSERT INTO public.provider_revision_replacements (old_id, new_id)
SELECT preset.old_id, preset.id
FROM builtin_provider_upgrades preset
JOIN public.plugins previous ON previous.id = preset.old_id
ON CONFLICT DO NOTHING;

CREATE TEMP TABLE custom_provider_replacements (
  old_id uuid PRIMARY KEY,
  new_id uuid NOT NULL UNIQUE
) ON COMMIT DROP;

WITH legacy AS MATERIALIZED (
  SELECT plugin.*,
    gen_random_uuid() AS replacement_id,
    pg_temp.migrate_provider_config(plugin.provider_config) AS replacement_config
  FROM public.plugins plugin
  WHERE plugin.capability = 'PROVIDER'
    AND NOT plugin.builtin
    AND plugin.kind = 'DECLARATIVE'
    AND plugin.provider_config IS NOT NULL
    AND NOT EXISTS (
      SELECT 1 FROM public.provider_revision_replacements replaced
      WHERE replaced.old_id = plugin.id
    )
    AND pg_temp.migrate_provider_config(plugin.provider_config) IS DISTINCT FROM plugin.provider_config
), installed AS (
  INSERT INTO public.plugins (
    id, name, version, digest, capability, kind, wasm_bytes, provider_config,
    signature, signing_key_id, manifest, enabled, builtin, created_at
  )
  SELECT replacement_id, name, 'migration:provider:' || replacement_id::text,
    encode(sha256(convert_to(replacement_config::text, 'UTF8')), 'hex'),
    capability, kind, wasm_bytes, replacement_config,
    NULL, NULL, manifest, enabled, false, created_at
  FROM legacy
  RETURNING id
), tracked AS (
  INSERT INTO public.provider_revision_replacements (old_id, new_id)
  SELECT legacy.id, legacy.replacement_id
  FROM legacy JOIN installed ON installed.id = legacy.replacement_id
  RETURNING old_id, new_id
)
INSERT INTO custom_provider_replacements (old_id, new_id)
SELECT old_id, new_id FROM tracked;

CREATE TEMP TABLE retired_provider_bindings (
  old_id uuid PRIMARY KEY,
  new_id uuid NOT NULL,
  reason text NOT NULL,
  propagate_revocation boolean NOT NULL
) ON COMMIT DROP;

INSERT INTO retired_provider_bindings (old_id, new_id, reason, propagate_revocation)
SELECT '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid,
  'c95b898e-6927-5786-8e89-017582614b31'::uuid,
  'Replaced by builtin DeepSeek 1.5.0 revision',
  false
WHERE EXISTS (SELECT 1 FROM public.plugins WHERE id = '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid);

INSERT INTO retired_provider_bindings (old_id, new_id, reason, propagate_revocation)
SELECT preset.old_id, preset.id,
  'Replaced by builtin ' || preset.name || ' ' || preset.version || ' revision',
  true
FROM builtin_provider_upgrades preset
JOIN public.plugins previous ON previous.id = preset.old_id;

INSERT INTO retired_provider_bindings (old_id, new_id, reason, propagate_revocation)
SELECT old_id, new_id, 'Migrated provider specializations to declarative configuration', true
FROM custom_provider_replacements;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch, created_at)
SELECT retired.new_id, revoked.actor, revoked.reason, revoked.config_epoch, revoked.created_at
FROM retired_provider_bindings retired
JOIN public.plugin_revocations revoked ON revoked.plugin_id = retired.old_id
WHERE retired.propagate_revocation
ON CONFLICT (plugin_id) DO NOTHING;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
SELECT retired.old_id, 'schema-migration', retired.reason, epoch.version
FROM retired_provider_bindings retired
CROSS JOIN public.config_epoch epoch
WHERE epoch.id = 1
ON CONFLICT (plugin_id) DO NOTHING;

UPDATE public.plugins plugin
SET enabled = false
FROM retired_provider_bindings retired
WHERE plugin.id = retired.old_id AND plugin.enabled;

UPDATE public.async_tasks task
SET provider_plugin_id = retired.new_id
FROM retired_provider_bindings retired
WHERE task.provider_plugin_id = retired.old_id
  AND task.status IN ('QUEUED', 'PROCESSING');

UPDATE public.async_tasks
SET upstream_adapter_config = pg_temp.migrate_provider_config(upstream_adapter_config)
WHERE status IN ('QUEUED', 'PROCESSING')
  AND upstream_adapter_config IS NOT NULL
  AND pg_temp.migrate_provider_config(upstream_adapter_config) IS DISTINCT FROM upstream_adapter_config;

UPDATE public.routes
SET adapter_overrides = pg_temp.migrate_provider_config(adapter_overrides)
WHERE pg_temp.migrate_provider_config(adapter_overrides) IS DISTINCT FROM adapter_overrides;

ALTER TABLE public.channels DISABLE TRIGGER channel_connection_changed;

UPDATE public.channels
SET adapter_config = pg_temp.migrate_provider_config(adapter_config),
    config_revision = config_revision + 1,
    updated_at = now()
WHERE pg_temp.migrate_provider_config(adapter_config) IS DISTINCT FROM adapter_config;

UPDATE public.channels
SET adapter_config = adapter_config || '{"model_list_probe":{"path":"/models","origin_relative":true,"auth":{"scheme":"bearer"}}}'::jsonb,
    config_revision = config_revision + 1,
    updated_at = now()
WHERE base_url ~* '^https://api\.deepseek\.com(?::443)?/anthropic/*$'
  AND NOT (adapter_config ? 'model_list_probe');

WITH revised AS (
  UPDATE public.channels channel
  SET adapter_version_id = retired.new_id,
      config_revision = channel.config_revision + 1,
      updated_at = now()
  FROM retired_provider_bindings retired
  WHERE channel.adapter_version_id = retired.old_id
  RETURNING channel.id, channel.adapter_version_id, channel.config_revision
), batched AS (
  SELECT id, adapter_version_id, config_revision,
    (row_number() OVER (ORDER BY id) - 1) / 50 AS batch
  FROM revised
), events AS (
  INSERT INTO public.outbox_events (event_id, kind, payload)
  SELECT gen_random_uuid(), 'catalog.channel_bindings_changed',
    jsonb_build_object(
      'bindings',
      jsonb_agg(
        jsonb_build_object(
          'id', id,
          'adapter_version_id', adapter_version_id,
          'config_revision', config_revision,
          'preserve_verification', true
        )
        ORDER BY id
      )
    )
  FROM batched GROUP BY batch ORDER BY batch
  RETURNING 1
)
SELECT count(*) FROM events;

ALTER TABLE public.channels ENABLE TRIGGER channel_connection_changed;

UPDATE public.config_epoch
SET version = version + 1, updated_at = now()
WHERE id = 1;
