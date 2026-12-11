ALTER TABLE public.models
  ADD COLUMN context_length integer,
  ADD CONSTRAINT models_context_length_check
    CHECK (context_length IS NULL OR (context_length BETWEEN 1 AND 100000000 AND context_length >= max_output_tokens));
