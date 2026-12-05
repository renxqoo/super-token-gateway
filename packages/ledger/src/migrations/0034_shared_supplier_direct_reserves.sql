SET LOCAL statement_timeout = '15min';

CREATE INDEX billing_holds_direct_supplier_scope_idx ON public.billing_holds USING gin (
  (lower(jsonb_path_query_array(supplier_holds,
    '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb) jsonb_path_ops
)
WHERE supplier_lease_id IS NULL
  AND (supplier_holds @> '[{"state":"HELD"}]'::jsonb OR supplier_holds @> '[{"state":"UNKNOWN"}]'::jsonb);

DO $migration$
DECLARE
  definition text;
  guarded text;
BEGIN
  SELECT pg_get_functiondef('public.funded_leased_settlements(uuid[],uuid[],uuid[],uuid[],uuid[],numeric[],numeric[],timestamptz)'::regprocedure)
  INTO definition;
  guarded := replace(definition,
    'sc.reserved_atoms >= sc.leased_atoms',
    'sc.reserved_atoms >= sc.required_atoms');
  guarded := replace(guarded,
    'c.reserved_atoms, obligations.leased_atoms',
    'c.reserved_atoms, obligations.leased_atoms + direct.atoms AS required_atoms');
  guarded := replace(guarded,
    '    ) obligations
  )',
    $sql$    ) obligations
    CROSS JOIN LATERAL (
      SELECT CASE WHEN count(*) = count(claim.atoms) THEN coalesce(sum(claim.atoms), 0) END AS atoms
      FROM public.billing_holds h
      CROSS JOIN LATERAL jsonb_array_elements(h.supplier_holds) AS entry
      CROSS JOIN LATERAL (SELECT CASE WHEN jsonb_typeof(entry->'held_atoms') = 'string'
        AND entry->>'held_atoms' ~ '^(0|[1-9][0-9]{0,37})$' THEN (entry->>'held_atoms')::numeric END AS atoms) claim
      WHERE h.supplier_lease_id IS NULL
        AND (h.supplier_holds @> '[{"state":"HELD"}]'::jsonb OR h.supplier_holds @> '[{"state":"UNKNOWN"}]'::jsonb)
        AND (lower(jsonb_path_query_array(h.supplier_holds,
              '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb
              @> jsonb_build_array(c.account_id::text, lower(c.currency), c.cell)
          OR lower(jsonb_path_query_array(h.supplier_holds,
              '$[*] ? (@.state == "HELD" || @.state == "UNKNOWN").keyvalue() ? (@.key == "account_id" || @.key == "currency" || @.key == "cell").value')::text)::jsonb
              @> jsonb_build_array(c.account_id::text, lower(c.currency), c.cell::text))
        AND entry->>'state' IN ('HELD', 'UNKNOWN') AND lower(entry->>'account_id') = c.account_id::text
        AND entry->>'currency' = c.currency AND entry->'cell' IN (to_jsonb(c.cell), to_jsonb(c.cell::text))
    ) direct
  )$sql$);
  IF strpos(guarded, 'sc.reserved_atoms >= sc.required_atoms') = 0
    OR strpos(guarded, 'obligations.leased_atoms + direct.atoms AS required_atoms') = 0
    OR strpos(guarded, ') direct') = 0
  THEN
    RAISE EXCEPTION 'Cannot install shared supplier direct reserve check';
  END IF;
  EXECUTE guarded;
END
$migration$;
