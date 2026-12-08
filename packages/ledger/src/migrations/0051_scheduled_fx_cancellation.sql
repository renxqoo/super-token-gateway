ALTER TABLE public.fx_rate_versions
  ADD COLUMN cancelled_at timestamptz,
  ADD COLUMN cancelled_by uuid,
  ADD COLUMN created_immediately boolean,
  ADD CONSTRAINT fx_cancellation_actor CHECK ((cancelled_at IS NULL) = (cancelled_by IS NULL)),
  ADD CONSTRAINT fx_cancellation_before_start CHECK (cancelled_at IS NULL OR cancelled_at < effective_from),
  DROP CONSTRAINT fx_rate_versions_pair_effective_uniq;

CREATE UNIQUE INDEX fx_rate_versions_pair_effective_uniq ON public.fx_rate_versions
  (base_currency, quote_currency, effective_from) WHERE cancelled_at IS NULL;

CREATE FUNCTION public.guard_fx_version() RETURNS trigger
LANGUAGE plpgsql SET search_path TO pg_catalog, public, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' AND NEW.cancelled_at IS NULL THEN RETURN NEW; END IF;
  IF TG_OP = 'UPDATE' AND OLD.cancelled_at IS NULL AND NEW.cancelled_at IS NOT NULL
     AND (to_jsonb(OLD) - 'cancelled_at' - 'cancelled_by') = (to_jsonb(NEW) - 'cancelled_at' - 'cancelled_by') THEN
    NEW.cancelled_at := clock_timestamp();
    IF NEW.cancelled_at >= OLD.effective_from THEN
      RETURN NULL;
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'FX versions are immutable' USING ERRCODE = 'P0403';
END;
$$;

DROP TRIGGER immutable_fx_rate_versions ON public.fx_rate_versions;
CREATE TRIGGER immutable_fx_rate_versions BEFORE INSERT OR DELETE OR UPDATE ON public.fx_rate_versions
  FOR EACH ROW EXECUTE FUNCTION public.guard_fx_version();
