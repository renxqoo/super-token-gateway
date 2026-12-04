DO $$
DECLARE occupied_id uuid;
BEGIN
  SELECT id INTO occupied_id
  FROM public.plugins
  WHERE id = '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Reserved builtin Provider identifier % is already occupied', occupied_id
      USING ERRCODE = '23505';
  END IF;
END;
$$;

CREATE TEMP TABLE deepseek_preset_v130 (
  old_id uuid,
  id uuid,
  name text,
  version text,
  digest text,
  config jsonb
) ON COMMIT DROP;

INSERT INTO deepseek_preset_v130 VALUES (
  '7e779a64-a416-5df0-807f-5fd87afbd95a'::uuid,
  '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid,
  'deepseek',
  'builtin:1.3.0',
  '0a4114ac742dca918d8108c9907939ddb59a12fa2b3fd6b6b8ee620efc267ea9',
  '{"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","backfill_missing_reasoning_on_tool_turns":true,"model_profiles":{"deepseek-flash":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-chat":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-reasoner":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":false}}}},"request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"}}}'::jsonb
);

INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
SELECT preset.id, preset.name, available.version, preset.digest, preset.config,
  'PROVIDER', 'DECLARATIVE', true, COALESCE(previous.enabled, true), 'epoch'
FROM deepseek_preset_v130 preset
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
FROM deepseek_preset_v130 preset
JOIN public.plugins previous ON previous.id = preset.old_id;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch, created_at)
SELECT preset.id, revoked.actor, revoked.reason, revoked.config_epoch, revoked.created_at
FROM deepseek_preset_v130 preset
JOIN public.plugin_revocations revoked ON revoked.plugin_id = preset.old_id
ON CONFLICT (plugin_id) DO NOTHING;

INSERT INTO public.plugin_revocations (plugin_id, actor, reason, config_epoch)
SELECT preset.old_id, 'schema-migration', 'Replaced by builtin DeepSeek 1.3.0 revision', epoch.version
FROM deepseek_preset_v130 preset
JOIN public.plugins previous ON previous.id = preset.old_id
CROSS JOIN public.config_epoch epoch
WHERE epoch.id = 1
ON CONFLICT (plugin_id) DO NOTHING;

UPDATE public.plugins plugin
SET enabled = false
FROM deepseek_preset_v130 preset
WHERE plugin.id = preset.old_id AND plugin.enabled;

UPDATE public.async_tasks task
SET provider_plugin_id = preset.id
FROM deepseek_preset_v130 preset
WHERE task.provider_plugin_id = preset.old_id
  AND task.status IN ('QUEUED', 'PROCESSING');

WITH revised AS (
  UPDATE public.channels channel
  SET provider_plugin_id = preset.id,
      config_revision = channel.config_revision + 1,
      updated_at = now()
  FROM deepseek_preset_v130 preset
  WHERE channel.provider_plugin_id = preset.old_id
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
UPDATE public.config_epoch
SET version = version + 1, updated_at = now()
WHERE id = 1 AND EXISTS (SELECT 1 FROM events);
