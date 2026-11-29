ALTER TABLE public.plugin_revocations DROP CONSTRAINT plugin_revocations_plugin_id_fkey;

CREATE FUNCTION public.require_plugin_for_revocation() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  PERFORM 1 FROM public.plugins WHERE id = NEW.plugin_id FOR KEY SHARE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Plugin revision does not exist' USING ERRCODE = '23503';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plugin_revocations_require_plugin
  BEFORE INSERT OR UPDATE OF plugin_id ON public.plugin_revocations
  FOR EACH ROW EXECUTE FUNCTION public.require_plugin_for_revocation();

WITH replacements(old_id, new_id) AS (
  VALUES
    ('4f08eb09-7967-5719-8323-10e3d951253b'::uuid, '11a52ff7-2194-5434-85b4-5b61c4556074'::uuid),
    ('6ca156f2-6757-5490-8efd-90aa65c438fe'::uuid, '4cb10a45-8d6b-54ae-8954-7c267dd4bb56'::uuid)
), migrated AS (
  UPDATE public.channels AS channel
  SET provider_plugin_id = replacements.new_id,
      config_revision = channel.config_revision + 1,
      updated_at = now()
  FROM replacements
  WHERE channel.provider_plugin_id = replacements.old_id
  RETURNING channel.id
)
UPDATE public.config_epoch
SET version = version + 1, updated_at = now()
WHERE id = 1 AND EXISTS (SELECT 1 FROM migrated);

DELETE FROM public.plugins
WHERE id IN ('4f08eb09-7967-5719-8323-10e3d951253b', '6ca156f2-6757-5490-8efd-90aa65c438fe');

CREATE FUNCTION public.reject_retired_builtin_provider_id() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
BEGIN
  IF NEW.id IN ('4f08eb09-7967-5719-8323-10e3d951253b', '6ca156f2-6757-5490-8efd-90aa65c438fe') THEN
    RAISE EXCEPTION 'Plugin revision identifier has been retired' USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER plugins_reject_retired_builtin_id
  BEFORE INSERT OR UPDATE OF id ON public.plugins
  FOR EACH ROW EXECUTE FUNCTION public.reject_retired_builtin_provider_id();
