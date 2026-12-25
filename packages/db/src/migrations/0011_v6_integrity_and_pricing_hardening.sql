ALTER TABLE public.price_versions
  ADD COLUMN IF NOT EXISTS is_dedicated boolean NOT NULL DEFAULT false;

UPDATE public.price_versions
SET is_dedicated = true
WHERE id IN (
  SELECT rate_card_price_version_id
  FROM public.pricing_modifiers
  WHERE rate_card_price_version_id IS NOT NULL
  UNION
  SELECT price_version_id
  FROM public.org_pricing_overrides
  WHERE price_version_id IS NOT NULL
);

CREATE INDEX IF NOT EXISTS price_versions_standard_active_idx
  ON public.price_versions (model_id, operation, side, currency, effective_from DESC, version DESC, id DESC)
  WHERE cancelled_at IS NULL AND is_dedicated = false;

ALTER TABLE public.async_tasks
  ADD COLUMN IF NOT EXISTS request_pricing_context jsonb;

ALTER TABLE public.async_tasks
  DROP CONSTRAINT IF EXISTS async_tasks_request_pricing_context_check;

ALTER TABLE public.async_tasks
  ADD CONSTRAINT async_tasks_request_pricing_context_check
  CHECK (request_pricing_context IS NULL OR jsonb_typeof(request_pricing_context) = 'object');

ALTER TABLE public.currencies
  DROP CONSTRAINT IF EXISTS currencies_minor_digits_le_decimals_check;

ALTER TABLE public.currencies
  ADD CONSTRAINT currencies_minor_digits_le_decimals_check
  CHECK (minor_digits <= decimals);

CREATE OR REPLACE FUNCTION public.lock_organization_settlement_currency() RETURNS trigger
  LANGUAGE plpgsql
  SET search_path TO 'pg_catalog', 'pg_temp'
  AS $$
BEGIN
  IF NEW.settlement_currency IS DISTINCT FROM OLD.settlement_currency THEN
    PERFORM 1 FROM public.wallets WHERE organization_id = OLD.id FOR UPDATE;
    IF EXISTS (SELECT 1 FROM public.wallet_transactions WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.wallet_grants WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.payment_orders WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.subscriptions WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_charges WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.enterprise_member_allocations WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (
        SELECT 1
        FROM public.api_key_spend_buckets sb
        JOIN public.api_keys k ON k.id = sb.api_key_id
        WHERE k.organization_id = OLD.id
        LIMIT 1
      )
      OR EXISTS (SELECT 1 FROM public.redeem_code_claims WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (
        SELECT 1
        FROM public.referral_rewards
        WHERE referrer_org_id = OLD.id OR referee_org_id = OLD.id
        LIMIT 1
      )
      OR EXISTS (SELECT 1 FROM public.invoices WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (SELECT 1 FROM public.usage_daily_rollups WHERE organization_id = OLD.id LIMIT 1)
      OR EXISTS (
        SELECT 1
        FROM public.wallets
        WHERE organization_id = OLD.id AND cash_atoms <> 0
        LIMIT 1
      )
    THEN
      RAISE EXCEPTION 'organizations.settlement_currency is locked'
        USING ERRCODE = 'check_violation';
    END IF;
    UPDATE public.wallets
    SET currency = NEW.settlement_currency,
        balance_version = balance_version + 1,
        updated_at = now()
    WHERE organization_id = OLD.id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS payment_orders_enforce_credit_currency ON public.payment_orders;

CREATE TRIGGER payment_orders_enforce_credit_currency
  BEFORE INSERT OR UPDATE OF organization_id, credit_currency ON public.payment_orders
  FOR EACH ROW
  EXECUTE FUNCTION public.enforce_payment_order_credit_currency();
