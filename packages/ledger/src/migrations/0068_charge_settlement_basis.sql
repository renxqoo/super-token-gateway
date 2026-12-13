CREATE TABLE public.billing_charge_settlement_bases (
  charge_id uuid PRIMARY KEY REFERENCES public.billing_charges(id) ON DELETE CASCADE,
  customer text NOT NULL CHECK (customer IN (
    'observed', 'estimated', 'observed_partial', 'request_completion',
    'input_characters', 'receipt', 'manual', 'unrecorded'
  )),
  supplier text NOT NULL CHECK (supplier IN (
    'observed', 'estimated', 'observed_partial', 'request_completion',
    'input_characters', 'receipt', 'manual', 'unrecorded'
  )),
  estimated_dimensions text[] CHECK (
    estimated_dimensions <@ ARRAY['input_tokens', 'output_tokens']::text[]
  )
);

DO $$
DECLARE
  role_name text;
BEGIN
  FOR role_name IN SELECT rolname FROM pg_roles WHERE rolname IN ('stg_data', 'stg_control', 'stg_worker', 'stg_audit')
  LOOP
    EXECUTE format('GRANT SELECT ON public.billing_charge_settlement_bases TO %I', role_name);
    IF role_name <> 'stg_audit' THEN
      EXECUTE format('GRANT INSERT ON public.billing_charge_settlement_bases TO %I', role_name);
    END IF;
  END LOOP;
END
$$;
