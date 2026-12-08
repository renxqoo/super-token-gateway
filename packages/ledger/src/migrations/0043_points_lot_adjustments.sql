ALTER TABLE public.wallet_lots
  DROP CONSTRAINT wallet_lots_check,
  ADD COLUMN adjusted_atoms numeric(38,0) NOT NULL DEFAULT 0;

WITH historic_adjustments AS (
  SELECT w.id AS wallet_id, split_part(e.account, ':', 2)::uuid AS lot_id,
    -sum(e.atoms) AS adjusted_atoms
  FROM public.wallets w
  JOIN public.funding_operations f ON f.entity_id = w.id
    AND f.side = 'CUSTOMER' AND f.kind = 'ADJUST'
  JOIN public.ledger_entries e ON e.entity_id = w.id AND e.journal_id = f.id
    AND e.side = 'CUSTOMER' AND e.kind = 'ADJUST' AND e.account LIKE 'lot:%:available'
  WHERE w.currency = 'POINTS' AND (f.amount_atoms < 0 OR f.payload ? 'reverse_adjustment_ref')
  GROUP BY w.id, split_part(e.account, ':', 2)::uuid
  HAVING sum(e.atoms) <> 0
), changed_lots AS (
  UPDATE public.wallet_lots l
  SET spent_atoms = l.spent_atoms - h.adjusted_atoms,
    adjusted_atoms = h.adjusted_atoms
  FROM historic_adjustments h
  WHERE l.id = h.lot_id AND l.wallet_id = h.wallet_id
  RETURNING l.wallet_id, l.adjusted_atoms
)
UPDATE public.wallets w
SET spent_atoms = w.spent_atoms - sums.adjusted_atoms
FROM (SELECT wallet_id, sum(adjusted_atoms) AS adjusted_atoms FROM changed_lots GROUP BY wallet_id) sums
WHERE w.id = sums.wallet_id;

ALTER TABLE public.wallet_lots
  ADD CONSTRAINT wallet_lots_adjusted_atoms_check CHECK (adjusted_atoms >= 0),
  ADD CONSTRAINT wallet_lots_check CHECK (
    issued_atoms = available_atoms + reserved_atoms + spent_atoms + expired_atoms + adjusted_atoms
  );
