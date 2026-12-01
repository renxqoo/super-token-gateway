WITH replacements(old_id, new_id) AS (
  VALUES
    ('db2b9ec8-ec60-5fca-8a06-5890e0070e8d'::uuid, '222fe9fb-d303-5f5b-8475-8250f7e636c8'::uuid),
    ('159bb4c4-6295-5883-8919-ca9409afc47b'::uuid, '6850d0bf-7f2a-5f7f-88cb-1a7c4cbb854e'::uuid),
    ('3a663e13-dc03-5610-84cf-f3183e22f0c3'::uuid, '9a785c81-d569-5e03-8731-2813ee7cbdd6'::uuid),
    ('1f6add9d-08fb-5ed2-8da3-fa160682728c'::uuid, 'b2bf40f9-597a-5ccd-802a-f18be75d82d8'::uuid)
)
UPDATE public.channels AS channel
SET provider_plugin_id = replacements.new_id, updated_at = now()
FROM replacements
WHERE channel.provider_plugin_id = replacements.old_id;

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

UPDATE public.channels SET adapter_config = pg_temp.explicit_adapter_overrides(adapter_config)
WHERE pg_temp.explicit_adapter_overrides(adapter_config) IS DISTINCT FROM adapter_config;

UPDATE public.routes SET adapter_overrides = pg_temp.explicit_adapter_overrides(adapter_overrides)
WHERE pg_temp.explicit_adapter_overrides(adapter_overrides) IS DISTINCT FROM adapter_overrides;
