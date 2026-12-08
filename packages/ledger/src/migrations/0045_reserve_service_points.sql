DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM public.billing_accounts WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.wallets WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.price_versions WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.supplier_root_balances WHERE currency = 'POINTS'
    UNION ALL SELECT 1 FROM public.fx_rate_versions WHERE base_currency = 'POINTS' OR quote_currency = 'POINTS'
  ) THEN
    RAISE EXCEPTION 'POINTS is already in use. Migrate the legacy currency before enabling service points.';
  END IF;
END
$$;

ALTER TABLE public.price_versions
  ADD CONSTRAINT price_versions_points_customer_only CHECK (currency <> 'POINTS' OR side = 'CUSTOMER');

ALTER TABLE public.fx_rate_versions
  ADD CONSTRAINT fx_rate_versions_points_quote_only CHECK (base_currency <> 'POINTS');

ALTER TABLE public.supplier_root_balances
  ADD CONSTRAINT supplier_root_balances_exclude_service_points CHECK (currency <> 'POINTS');

ALTER TABLE public.wallets
  ADD CONSTRAINT wallets_points_prepaid CHECK (
    currency <> 'POINTS' OR (credit_limit_atoms = 0 AND policy = 'GIFT_FIRST')
  );
