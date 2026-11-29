WITH replacements(old_id, new_id) AS (
  VALUES
    ('4f08eb09-7967-5719-8323-10e3d951253b'::uuid, '11a52ff7-2194-5434-85b4-5b61c4556074'::uuid),
    ('6ca156f2-6757-5490-8efd-90aa65c438fe'::uuid, '4cb10a45-8d6b-54ae-8954-7c267dd4bb56'::uuid)
)
UPDATE public.channels AS channel
SET provider_plugin_id = replacements.new_id, updated_at = now()
FROM replacements
WHERE channel.provider_plugin_id = replacements.old_id;
