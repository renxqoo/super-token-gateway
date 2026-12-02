CREATE INDEX billing_reconciliation_supplier_overrun_idx
ON public.billing_holds (created_at, request_id)
WHERE supplier_holds @> '[{"overrun":{"state":"PENDING"}}]'::jsonb;

CREATE FUNCTION public.isolate_underfunded_supplier_accounts(p_accounts uuid[], p_currencies text[]) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path TO 'pg_catalog', 'public'
AS $$
DECLARE
  new_version integer;
BEGIN
  PERFORM id FROM public.upstream_accounts
  WHERE id = ANY(p_accounts) ORDER BY id FOR NO KEY UPDATE;
  PERFORM account_id FROM public.supplier_root_balances
  WHERE (account_id, currency) IN (SELECT * FROM unnest(p_accounts, p_currencies)) ORDER BY account_id, currency FOR NO KEY UPDATE;
  PERFORM account_id FROM public.supplier_cells
  WHERE (account_id, currency) IN (SELECT * FROM unnest(p_accounts, p_currencies)) ORDER BY account_id, currency, cell FOR NO KEY UPDATE;

  UPDATE public.upstream_accounts a
  SET state = 'RECONCILE_REQUIRED', revision = revision + 1, updated_at = now()
  WHERE a.id = ANY(p_accounts) AND a.state = 'ACTIVE' AND a.id IN (
    SELECT account_id FROM (
      SELECT account_id, currency, balance_atoms AS free FROM public.supplier_root_balances
      WHERE (account_id, currency) IN (SELECT * FROM unnest(p_accounts, p_currencies))
      UNION ALL
      SELECT account_id, currency, balance_atoms - reserved_atoms FROM public.supplier_cells
      WHERE (account_id, currency) IN (SELECT * FROM unnest(p_accounts, p_currencies))
    ) funding GROUP BY account_id, currency HAVING sum(free) < 0
  );
  IF FOUND THEN
    UPDATE public.config_epoch SET version = version + 1, updated_at = now()
    WHERE id = 1 RETURNING version::integer INTO new_version;
  END IF;
  RETURN new_version;
END;
$$;

REVOKE ALL ON FUNCTION public.isolate_underfunded_supplier_accounts(uuid[], text[]) FROM PUBLIC;

DO $$
DECLARE
  role_name text;
BEGIN
  IF to_regrole('stg_data') IS NOT NULL THEN
    GRANT SELECT ON public.supplier_root_balances TO stg_data;
    GRANT UPDATE (balance_atoms, revision) ON public.supplier_root_balances TO stg_data;
  END IF;
  FOREACH role_name IN ARRAY ARRAY['stg_data', 'stg_control', 'stg_worker'] LOOP
    IF to_regrole(role_name) IS NOT NULL THEN
      EXECUTE format('GRANT EXECUTE ON FUNCTION public.isolate_underfunded_supplier_accounts(uuid[], text[]) TO %I', role_name);
    END IF;
  END LOOP;
END;
$$;
