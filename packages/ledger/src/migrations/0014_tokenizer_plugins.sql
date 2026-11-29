ALTER TABLE public.plugins
    DROP CONSTRAINT plugins_capability_check,
    DROP CONSTRAINT plugins_check,
    ADD CONSTRAINT plugins_capability_check CHECK (capability IN ('CONTENT', 'PROVIDER', 'TOKENIZER')),
    ADD CONSTRAINT plugins_check CHECK (
        (capability = 'CONTENT' AND kind IN ('WASM', 'WEBHOOK'))
        OR (capability = 'PROVIDER' AND kind IN ('DECLARATIVE', 'WASM'))
        OR (capability = 'TOKENIZER' AND kind = 'WASM')
    );
