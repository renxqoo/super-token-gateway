ALTER TABLE public.wallets
  ALTER COLUMN spent_atoms TYPE numeric,
  ALTER COLUMN expired_atoms TYPE numeric,
  ADD CONSTRAINT wallets_lifetime_atoms_integer_check CHECK (
    spent_atoms < 'Infinity'::numeric AND expired_atoms < 'Infinity'::numeric
    AND scale(spent_atoms) = 0 AND scale(expired_atoms) = 0
  );
