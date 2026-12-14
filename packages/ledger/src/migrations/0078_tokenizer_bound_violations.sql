CREATE TABLE public.tokenizer_bound_violations (
  proof_id text PRIMARY KEY,
  route_id uuid NOT NULL,
  plugin_id uuid NOT NULL,
  request_id uuid NOT NULL,
  bound_tokens numeric NOT NULL,
  observed_tokens numeric NOT NULL,
  recorded_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CONSTRAINT tokenizer_bound_violations_quantity_check CHECK (observed_tokens > bound_tokens AND bound_tokens > 0)
);
