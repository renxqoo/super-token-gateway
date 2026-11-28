UPDATE public.async_tasks AS task
SET refund_id = operation.id
FROM public.funding_operations AS operation
JOIN public.billing_charges AS charge ON charge.id = operation.entity_id
WHERE task.refund_eligibility = 'AUTO_REFUNDED'
  AND task.refund_id IS NULL
  AND operation.side = 'CUSTOMER'
  AND operation.kind = 'REFUND'
  AND operation.entity_id = task.charge_id
  AND charge.refunded_atoms = charge.customer_atoms
  AND operation.amount_atoms = charge.customer_atoms
  AND operation.reason LIKE 'Verified upstream system failure (%)'
  AND operation.external_ref = 'auto-refund:async-task:' || task.id;

UPDATE public.async_tasks
SET refund_eligibility = 'MANUAL_REVIEW'
WHERE refund_eligibility = 'AUTO_REFUNDED'
  AND refund_id IS NULL;

ALTER TABLE public.async_tasks
  ADD CONSTRAINT async_tasks_auto_refund_receipt_check
  CHECK (refund_eligibility <> 'AUTO_REFUNDED' OR refund_id IS NOT NULL);
