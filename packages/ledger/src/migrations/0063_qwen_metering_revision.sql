WITH installed AS (
  INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
  SELECT $q$ef1b3f4c-2d5c-5ac8-8b75-23c2a6b6ac91$q$::uuid, $q$qwen$q$, $q$builtin:1.1.0$q$, $q$ef1b3f4c2d5c5ac8eb7523c2a6b6ac91df6a692cb601aea70475032f69fc6de9$q$,
    $q${"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"include_stream_usage_option":true,"reasoning_field":"reasoning_content","text_input_controls":{"enable_thinking":"boolean","thinking_budget":"nonnegative_integer"},"usage_cache_partition":{"hit_field":"prompt_tokens_details.cached_tokens","writes":{"total_fields":["prompt_tokens_details.cache_creation_input_tokens","prompt_tokens_details.cache_write_tokens"],"ttl_5m_field":"prompt_tokens_details.cache_creation.ephemeral_5m_input_tokens","ttl_1h_field":"prompt_tokens_details.cache_creation.ephemeral_1h_input_tokens"}},"request_transforms":[{"op":"rename","from":"max_completion_tokens","to":"max_tokens","overwrite":false},{"op":"drop","path":"max_completion_tokens"}],"error_rules":[{"when_http_status":[200],"path":"code","in":["Throttling","Throttling.RateQuota","Throttling.AllocationQuota"],"retry_kind":"rate_limit","message_path":"message"},{"when_http_status":[200],"path":"code","in":["InvalidApiKey","Arrearage"],"retry_kind":"auth_error","message_path":"message"}],"endpoints":{"chat":{"path":"/compatible-mode/v1/chat/completions"},"embeddings":{"path":"/compatible-mode/v1/embeddings"},"completions":{"path":"/compatible-mode/v1/completions"},"default":{"path":"/compatible-mode/v1/chat/completions"}}}$q$::jsonb,
    $q$PROVIDER$q$, $q$DECLARATIVE$q$, true,
    COALESCE((SELECT enabled FROM public.plugins WHERE id = $q$2b9f2f42-23dc-50c1-885c-6bfb109e5106$q$::uuid), true)
      AND NOT EXISTS (SELECT 1 FROM public.plugin_revocations WHERE plugin_id = $q$2b9f2f42-23dc-50c1-885c-6bfb109e5106$q$::uuid),
    $q$epoch$q$
  RETURNING id
)
UPDATE public.config_epoch SET version = version + 1
WHERE id = 1 AND EXISTS (SELECT 1 FROM installed);
