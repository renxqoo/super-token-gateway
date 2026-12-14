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

WITH replacements(old_id, new_id) AS (
  VALUES
    ('3a663e13-dc03-5610-84cf-f3183e22f0c3'::uuid, 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    ('9a785c81-d569-5e03-8731-2813ee7cbdd6'::uuid, 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    ('7e779a64-a416-5df0-807f-5fd87afbd95a'::uuid, 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    ('0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid, 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    ('ea8798cd-7213-5910-8548-50e37b498d60'::uuid, 'c95b898e-6927-5786-8e89-017582614b31'::uuid),
    ('1f6add9d-08fb-5ed2-8da3-fa160682728c'::uuid, '6506c7fb-b290-55f0-855c-0aca2f10f677'::uuid),
    ('b2bf40f9-597a-5ccd-802a-f18be75d82d8'::uuid, '6506c7fb-b290-55f0-855c-0aca2f10f677'::uuid)
)
UPDATE public.channels AS channel
SET adapter_version_id = replacements.new_id, updated_at = now()
FROM replacements
WHERE channel.adapter_version_id = replacements.old_id;

UPDATE public.channels
SET adapter_config = pg_temp.migrate_provider_config(adapter_config),
    updated_at = now()
WHERE pg_temp.migrate_provider_config(adapter_config) IS DISTINCT FROM adapter_config;

UPDATE public.channels
SET adapter_config = adapter_config || '{"model_list_probe":{"path":"/models","origin_relative":true,"auth":{"scheme":"bearer"}}}'::jsonb,
    updated_at = now()
WHERE base_url ~* '^https://api\.deepseek\.com(?::443)?/anthropic/*$'
  AND NOT (adapter_config ? 'model_list_probe');

UPDATE public.routes
SET adapter_overrides = pg_temp.migrate_provider_config(adapter_overrides),
    updated_at = now()
WHERE pg_temp.migrate_provider_config(adapter_overrides) IS DISTINCT FROM adapter_overrides;
