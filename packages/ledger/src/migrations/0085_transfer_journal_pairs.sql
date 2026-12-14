CREATE INDEX wallet_lots_enterprise_source_idx ON public.wallet_lots(enterprise_source_lot_id)
  WHERE enterprise_source_lot_id IS NOT NULL;

CREATE OR REPLACE FUNCTION public.check_ledger_journal_balance() RETURNS trigger
    LANGUAGE plpgsql
    SET search_path TO 'pg_catalog', 'public', 'pg_temp'
    AS $$
DECLARE
  line_count INTEGER;
  total NUMERIC(38,0);
BEGIN
  IF NEW.kind = 'TRANSFER' THEN
    IF NEW.side <> 'CUSTOMER' OR NEW.atoms = 0 OR (NEW.ordinal % 2 = 0) <> (NEW.atoms < 0)
      OR NOT EXISTS (
        SELECT FROM public.ledger_entries e
        WHERE e.journal_id = NEW.journal_id AND e.created_at = NEW.created_at
          AND e.ordinal = (NEW.ordinal # 1)::smallint AND e.kind = 'TRANSFER'
          AND e.side = NEW.side AND e.currency = NEW.currency AND e.entity_id <> NEW.entity_id
          AND e.atoms = -NEW.atoms
      ) THEN
      RAISE EXCEPTION 'unbalanced ledger journal: %', NEW.journal_id USING ERRCODE = 'P0422';
    END IF;
    RETURN NULL;
  END IF;
  SELECT count(*), coalesce(sum(atoms), 0) INTO line_count, total
  FROM public.ledger_entries
  WHERE journal_id = NEW.journal_id AND created_at = NEW.created_at;
  IF line_count < 2 OR total <> 0 THEN
    RAISE EXCEPTION 'unbalanced ledger journal: %', NEW.journal_id USING ERRCODE = 'P0422';
  END IF;
  RETURN NULL;
END;
$$;
