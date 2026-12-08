DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.currencies WHERE code = 'POINTS'
    UNION ALL SELECT 1 FROM public.billing_accounts WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.pricing_templates WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.price_version_snapshots WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.model_catalog WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.platform_credit_default_policies WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.enterprise_applications WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.pending_enterprise_openings WHERE currency = 'POINTS'
  ) THEN
    RAISE EXCEPTION 'POINTS is already in use. Migrate the legacy currency before enabling service points.';
  END IF;
END
$$;

ALTER TABLE public.currencies
  ADD CONSTRAINT currencies_exclude_service_points CHECK (code <> 'POINTS');

ALTER TABLE public.pricing_templates
  ADD CONSTRAINT pricing_templates_points_customer_only CHECK (currency <> 'POINTS' OR side = 'CUSTOMER');
