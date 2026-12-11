UPDATE public.channels
SET adapter_config = adapter_config - 'balance_query'
WHERE jsonb_typeof(adapter_config) = 'object' AND adapter_config ? 'balance_query';
