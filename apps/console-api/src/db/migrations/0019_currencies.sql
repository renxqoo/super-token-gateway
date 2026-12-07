CREATE TABLE public.currencies (
  code text PRIMARY KEY CHECK (code ~ '^[A-Z]{3,8}$'),
  name text NOT NULL CHECK (char_length(name) BETWEEN 1 AND 80),
  symbol text CHECK (char_length(symbol) BETWEEN 1 AND 16)
);

INSERT INTO public.currencies (code, name, symbol) VALUES
  ('USD', '美元', '$'),
  ('CNY', '人民币', '¥');
