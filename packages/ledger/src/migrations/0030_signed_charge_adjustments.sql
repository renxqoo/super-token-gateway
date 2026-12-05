UPDATE public.funding_operations
SET kind = 'ADJUST',
    amount_atoms = -amount_atoms,
    payload = payload - 'charge_adjustment',
    receipt = receipt || jsonb_build_object('delta_atoms', (-amount_atoms)::text)
WHERE side = 'CUSTOMER' AND kind = 'REFUND' AND payload @> '{"charge_adjustment":true}'::jsonb;

UPDATE public.funding_operations
SET payload = payload || '{"unclassified_refund":true}'::jsonb
WHERE side = 'CUSTOMER' AND kind = 'REFUND' AND NOT (payload ? 'charge_adjustment')
  AND NOT EXISTS (
    SELECT 1 FROM public.async_tasks t WHERE t.refund_id = funding_operations.id
  );
