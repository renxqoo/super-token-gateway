SET LOCAL statement_timeout = '15min';

CREATE INDEX billing_holds_direct_single_cell_idx ON public.billing_holds
  (lower(supplier_holds->0->>'account_id'), (supplier_holds->0->>'currency'), (supplier_holds->0->'cell'))
  WHERE supplier_lease_id IS NULL AND supplier_holds->1 IS NULL
    AND supplier_holds->0->>'state' IN ('HELD','UNKNOWN');

CREATE INDEX billing_holds_direct_multiple_idx ON public.billing_holds (request_id)
  WHERE supplier_lease_id IS NULL AND supplier_holds->1 IS NOT NULL
    AND (supplier_holds @> '[{"state":"HELD"}]' OR supplier_holds @> '[{"state":"UNKNOWN"}]');
