WITH collected AS (
  SELECT entity_id AS wallet_id, split_part(account, ':', 2)::uuid AS lot_id,
    -sum(atoms) AS adjusted_atoms
  FROM public.ledger_entries
  WHERE side = 'CUSTOMER' AND kind = 'DEBT_COLLECT' AND currency = 'POINTS'
    AND request_id IS NULL AND account LIKE 'lot:%:available' AND atoms < 0
  GROUP BY entity_id, split_part(account, ':', 2)::uuid
), changed_lots AS (
  UPDATE public.wallet_lots l
  SET spent_atoms = l.spent_atoms - c.adjusted_atoms,
    adjusted_atoms = l.adjusted_atoms + c.adjusted_atoms
  FROM collected c
  WHERE l.wallet_id = c.wallet_id AND l.id = c.lot_id
  RETURNING l.wallet_id, c.adjusted_atoms
)
UPDATE public.wallets w
SET spent_atoms = w.spent_atoms - totals.adjusted_atoms
FROM (SELECT wallet_id, sum(adjusted_atoms) AS adjusted_atoms FROM changed_lots GROUP BY wallet_id) totals
WHERE w.id = totals.wallet_id;
