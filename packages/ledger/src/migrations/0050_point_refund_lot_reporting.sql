CREATE INDEX funding_operations_customer_adjustment_lot_idx
ON public.funding_operations (entity_id, lower(payload->>'target_lot_id'))
WHERE side = 'CUSTOMER' AND kind = 'ADJUST' AND payload ? 'target_lot_id';
