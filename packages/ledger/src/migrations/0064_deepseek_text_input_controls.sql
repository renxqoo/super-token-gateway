WITH installed AS (
  INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
  SELECT 'ea8798cd-7213-5910-8548-50e37b498d60'::uuid, 'deepseek', available.version, 'ea8798cd7213c910054850e37b498d608cc8261fa584bfc25cec95bc5317f02e',
    $config${"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","text_input_controls":{"thinking":[null,{"type":"disabled"},{"type":"enabled"}]},"backfill_missing_reasoning_on_tool_turns":true,"model_profiles":{"deepseek-flash":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-chat":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":true,"chat_disable_via":"thinking_disabled"}},"request_aliases":{"chat":[{"source":"thinking","target":"reasoning_effort","when":{"type":"disabled"},"value":"none"}]}},"deepseek-reasoner":{"reasoning_by_protocol":{"chat":{"kind":"effort","can_disable":false}}}},"request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"usage_cache_partition":{"hit_field":"prompt_cache_hit_tokens","miss_field":"prompt_cache_miss_tokens"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"}}}$config$::jsonb,
    'PROVIDER', 'DECLARATIVE', true,
    COALESCE((SELECT enabled FROM public.plugins WHERE id = '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid), true)
      AND NOT EXISTS (SELECT 1 FROM public.plugin_revocations WHERE plugin_id = '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid),
    'epoch'
  FROM (
    SELECT suffix, CASE WHEN suffix = 0 THEN 'builtin:1.4.0' ELSE 'builtin:1.4.0+' || suffix END AS version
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
