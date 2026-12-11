LOCK TABLE public.model_catalog IN ACCESS EXCLUSIVE MODE;

DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.model_catalog m
    LEFT JOIN public.price_version_snapshots p ON p.id = m.list_price_version_id
    WHERE m.list_price_version_id IS NOT NULL AND p.side IS DISTINCT FROM 'CUSTOMER'
  ) THEN
    RAISE EXCEPTION 'Mirror existing market customer price versions before cutover';
  END IF;
END
$$;

UPDATE public.model_catalog SET list_rates = (list_rates #>> '{}')::jsonb
WHERE jsonb_typeof(list_rates) = 'string';

ALTER TABLE public.model_catalog RENAME COLUMN list_price_version_id TO market_price_version_id;

WITH manual AS MATERIALIZED (
  SELECT name, gen_random_uuid() AS id, currency, list_rates AS rates
  FROM public.model_catalog
  WHERE market_price_version_id IS NULL AND (list_rates <> '{}'::jsonb OR currency <> 'USD')
), snapshots AS (
  INSERT INTO public.price_version_snapshots (id, side, currency, rates)
  SELECT id, 'CUSTOMER', currency, rates FROM manual RETURNING id
)
UPDATE public.model_catalog m SET market_price_version_id = manual.id
FROM manual JOIN snapshots USING (id)
WHERE m.name = manual.name;

ALTER TABLE public.model_catalog
  ADD CONSTRAINT model_catalog_market_price_version_fkey FOREIGN KEY (market_price_version_id)
    REFERENCES public.price_version_snapshots(id),
  DROP COLUMN list_rates,
  DROP COLUMN currency;
