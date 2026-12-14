WITH installed AS (
  INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
  SELECT '994a60e9-5cbd-5021-8b25-4e4880f8d035'::uuid, 'deepseek', available.version, '994a60e95cbd80219b254e4880f8d0357b6ab0dbb53c289ddae4694ba63a5bc1',
    $config${"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","text_input_controls":{"thinking":[null,{"type":"disabled"},{"type":"enabled"}]},"backfill_missing_reasoning_on_tool_turns":true,"messages_compat":{"envelope_field":"dsh_plugin_packages","effort_values":["low","high","max"],"prefix_reasoning_history":true},"model_profiles":{"deepseek-flash":{"input_image_tokens":{"chat":{"max_tokens_per_image":1024,"endpoints":["https://api.deepseek.com/chat/completions","https://api.deepseek.com/v1/chat/completions"]}},"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-chat":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-reasoner":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":false}}}},"request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"}}}$config$::jsonb,
    'PROVIDER', 'DECLARATIVE', true,
    COALESCE((SELECT enabled FROM public.plugins WHERE id = 'c95b898e-6927-5786-8e89-017582614b31'::uuid), true)
      AND NOT EXISTS (SELECT 1 FROM public.plugin_revocations WHERE plugin_id = 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    'epoch'
  FROM (
    SELECT suffix, CASE WHEN suffix = 0 THEN 'builtin:1.6.0' ELSE 'builtin:1.6.0+' || suffix END AS version
    FROM generate_series(0, (SELECT count(*) FROM public.plugins WHERE name = 'deepseek')) AS suffix
  ) available
  WHERE NOT EXISTS (
    SELECT 1 FROM public.plugins WHERE name = 'deepseek' AND version = available.version
  )
  ORDER BY available.suffix
  LIMIT 1
  RETURNING id
)
UPDATE public.config_epoch SET version = version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM installed);
