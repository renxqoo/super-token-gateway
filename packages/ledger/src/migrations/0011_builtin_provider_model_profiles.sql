DO $$
DECLARE occupied_id uuid;
BEGIN
  SELECT id INTO occupied_id
  FROM public.plugins
  WHERE id IN ('11a52ff7-2194-5434-85b4-5b61c4556074', '4cb10a45-8d6b-54ae-8954-7c267dd4bb56')
  ORDER BY id
  LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Reserved builtin Provider identifier % is already occupied', occupied_id
      USING ERRCODE = '23505';
  END IF;
END;
$$;

WITH definitions(id, name, version, digest, provider_config) AS (
  VALUES
    ('11a52ff7-2194-5434-85b4-5b61c4556074'::uuid, 'openai', 'builtin:1.1.0', '11a52ff72194943445b45b61c4556074b3648237a70cc1bd685d7ef83f3f14d4', '{"base_dialect":"openai_chat","usage_dialect":"openai","stream_framing":"sse","auth":{"scheme":"bearer"},"endpoints":{"chat":{"path":"/v1/chat/completions"},"embeddings":{"path":"/v1/embeddings"},"moderations":{"path":"/v1/moderations"},"completions":{"path":"/v1/completions"},"images":{"path":"/v1/images/generations"},"image_edits":{"path":"/v1/images/edits"},"speech":{"path":"/v1/audio/speech"},"transcription":{"path":"/v1/audio/transcriptions"},"translation":{"path":"/v1/audio/translations"},"default":{"path":"/v1/chat/completions"},"responses":{"path":"/v1/responses"}},"include_stream_usage_option":true,"model_profiles":{"gpt-5.2":{"reasoning":{"kind":"effort","values":["none","low","medium","high","xhigh"]},"conditional_parameters":{"chat":[{"path":"reasoning_effort","values":["low","medium","high","xhigh"],"policy":{"blocked_parameters":["temperature","top_p","logprobs","top_logprobs"]}}],"responses":[{"path":"reasoning.effort","values":["low","medium","high","xhigh"],"policy":{"blocked_parameters":["temperature","top_p","logprobs","top_logprobs"]}}]}},"gpt-5.2-2025-12-11":{"reasoning":{"kind":"effort","values":["none","low","medium","high","xhigh"]},"conditional_parameters":{"chat":[{"path":"reasoning_effort","values":["low","medium","high","xhigh"],"policy":{"blocked_parameters":["temperature","top_p","logprobs","top_logprobs"]}}],"responses":[{"path":"reasoning.effort","values":["low","medium","high","xhigh"],"policy":{"blocked_parameters":["temperature","top_p","logprobs","top_logprobs"]}}]}},"o3":{"reasoning":{"kind":"effort","values":["low","medium","high"]}},"o3-2025-04-16":{"reasoning":{"kind":"effort","values":["low","medium","high"]}},"gpt-4.1":{"reasoning":{"kind":"unsupported"}},"gpt-4.1-2025-04-14":{"reasoning":{"kind":"unsupported"}}}}'::jsonb),
    ('4cb10a45-8d6b-54ae-8954-7c267dd4bb56'::uuid, 'anthropic', 'builtin:1.1.0', '4cb10a458d6b24ae49547c267dd4bb565f2190727fd071f4f2fe868a942354c7', '{"base_dialect":"anthropic_messages","usage_dialect":"anthropic","model_profiles":{"claude-sonnet-4-6":{"reasoning":{"kind":"effort","adaptive":true,"values":["none","low","medium","high","max"]}},"claude-opus-4-6":{"reasoning":{"kind":"effort","adaptive":true,"values":["none","low","medium","high","max"]}},"claude-opus-5-5":{"reasoning":{"kind":"effort","values":["low","medium","high","xhigh","max"]},"parameters":{"messages":{"blocked_parameters":["temperature","top_p","top_k"],"parameter_values":{"tool_choice.type":["auto","none"],"thinking.type":["adaptive"]}}}}},"stream_framing":"sse","auth":{"scheme":"header","header_name":"x-api-key"},"extra_headers":{"anthropic-version":"2023-06-01"},"endpoints":{"messages":{"path":"/v1/messages"},"chat":{"path":"/v1/messages"},"responses":{"path":"/v1/messages"},"gemini":{"path":"/v1/messages"},"default":{"path":"/v1/messages"}}}'::jsonb)
)
INSERT INTO public.plugins (id, name, version, digest, provider_config, capability, kind, builtin, enabled, created_at)
SELECT definition.id, definition.name, available.version, definition.digest, definition.provider_config,
       'PROVIDER', 'DECLARATIVE', true, true, 'epoch'
FROM definitions AS definition
CROSS JOIN LATERAL (
  SELECT candidate.version
  FROM generate_series(0, (SELECT count(*) FROM public.plugins WHERE name = definition.name)) AS suffix(value)
  CROSS JOIN LATERAL (
    SELECT CASE WHEN suffix.value = 0 THEN definition.version
                ELSE definition.version || '+' || suffix.value::text END AS version
  ) AS candidate
  WHERE NOT EXISTS (
    SELECT 1 FROM public.plugins
    WHERE name = definition.name AND version = candidate.version
  )
  ORDER BY suffix.value
  LIMIT 1
) AS available;
