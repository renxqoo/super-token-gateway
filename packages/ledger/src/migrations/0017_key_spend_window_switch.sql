ALTER TABLE public.api_keys
  ADD COLUMN spend_window_changed_at timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN monthly_window_start timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN monthly_spent_atoms numeric(38,0) NOT NULL DEFAULT 0,
  ADD COLUMN lifetime_window_start timestamptz NOT NULL DEFAULT now(),
  ADD COLUMN lifetime_spent_atoms numeric(38,0) NOT NULL DEFAULT 0,
  ADD CONSTRAINT api_keys_monthly_spent_atoms_check CHECK (monthly_spent_atoms >= 0),
  ADD CONSTRAINT api_keys_lifetime_spent_atoms_check CHECK (lifetime_spent_atoms >= 0);

UPDATE public.api_keys SET
  spend_window_changed_at = spend_window_start,
  monthly_window_start = spend_window_start,
  monthly_spent_atoms = spent_atoms,
  lifetime_window_start = spend_window_start,
  lifetime_spent_atoms = spent_atoms;
