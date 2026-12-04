WITH replacements(old_id, new_id) AS (
  VALUES
    ('3a663e13-dc03-5610-84cf-f3183e22f0c3'::uuid, '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid),
    ('9a785c81-d569-5e03-8731-2813ee7cbdd6'::uuid, '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid),
    ('7e779a64-a416-5df0-807f-5fd87afbd95a'::uuid, '0a4114ac-742d-5a91-8d81-08c9907939dd'::uuid)
)
UPDATE public.channels AS channel
SET provider_plugin_id = replacements.new_id, updated_at = now()
FROM replacements
WHERE channel.provider_plugin_id = replacements.old_id;

ALTER TABLE public.billing_accounts
  ADD COLUMN IF NOT EXISTS customer_group_id text,
  DROP CONSTRAINT IF EXISTS billing_accounts_customer_group_id_check,
  ADD CONSTRAINT billing_accounts_customer_group_id_check CHECK (
    customer_group_id IS NULL
    OR (char_length(customer_group_id) >= 1 AND char_length(customer_group_id) <= 120)
  );

ALTER TABLE public.api_key_records
  ADD COLUMN IF NOT EXISTS rpm integer,
  ADD COLUMN IF NOT EXISTS tpm bigint,
  ADD COLUMN IF NOT EXISTS tags text[] NOT NULL DEFAULT '{}'::text[],
  DROP CONSTRAINT IF EXISTS api_key_records_rpm_check,
  ADD CONSTRAINT api_key_records_rpm_check CHECK (rpm IS NULL OR rpm > 0),
  DROP CONSTRAINT IF EXISTS api_key_records_tpm_check,
  ADD CONSTRAINT api_key_records_tpm_check CHECK (tpm IS NULL OR tpm > 0);

ALTER TABLE public.pricing_templates
  ADD COLUMN IF NOT EXISTS pricing_spec jsonb,
  DROP CONSTRAINT IF EXISTS pricing_templates_pricing_spec_check,
  ADD CONSTRAINT pricing_templates_pricing_spec_check CHECK (
    pricing_spec IS NULL OR jsonb_typeof(pricing_spec) = 'object'
  );

ALTER TABLE public.price_version_snapshots
  ADD COLUMN IF NOT EXISTS pricing_spec jsonb,
  DROP CONSTRAINT IF EXISTS price_version_snapshots_pricing_spec_check,
  ADD CONSTRAINT price_version_snapshots_pricing_spec_check CHECK (
    pricing_spec IS NULL OR jsonb_typeof(pricing_spec) = 'object'
  );
