WITH replacements(old_id, new_id) AS (
  VALUES
    ('3a663e13-dc03-5610-84cf-f3183e22f0c3'::uuid, '7e779a64-a416-5df0-807f-5fd87afbd95a'::uuid),
    ('9a785c81-d569-5e03-8731-2813ee7cbdd6'::uuid, '7e779a64-a416-5df0-807f-5fd87afbd95a'::uuid)
)
UPDATE public.channels AS channel
SET provider_plugin_id = replacements.new_id, updated_at = now()
FROM replacements
WHERE channel.provider_plugin_id = replacements.old_id;
