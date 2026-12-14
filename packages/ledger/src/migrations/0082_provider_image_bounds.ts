import type { TransactionSQL } from "bun";
import { pluginRegistrationDigest } from "../catalog-epoch.ts";

const previous = "c95b898e-6927-5786-8e89-017582614b31";
const preset = "994a60e9-5cbd-5021-8b25-4e4880f8d035";

type Candidate = Pick<
  Parameters<typeof pluginRegistrationDigest>[0],
  "name" | "manifest" | "provider_config"
> & {
  id: string;
};

export async function migrateProviderImageBounds(tx: TransactionSQL): Promise<void> {
  await tx`
    CREATE TEMP TABLE image_channel_upgrade ON COMMIT DROP AS
    SELECT c.id, c.adapter_version_id AS original, NULL::uuid AS replacement
    FROM public.channels c JOIN public.plugins p ON p.id = c.adapter_version_id
    WHERE c.base_url ~* '^https://api[.]deepseek[.]com(:443)?(/v1)?/?$'
      AND p.enabled AND p.capability = 'PROVIDER' AND p.kind = 'DECLARATIVE'
      AND NOT EXISTS (SELECT 1 FROM public.plugin_revocations v WHERE v.plugin_id = p.id)
      AND (p.id = ${previous}::uuid OR (
        NOT p.builtin AND p.signature IS NULL AND p.signing_key_id IS NULL
        AND p.provider_config->>'base_dialect' = 'openai_chat'
        AND p.provider_config->>'usage_dialect' = 'openai'
        AND p.provider_config #> '{model_profiles,*,input_image_tokens,chat}' IS NULL
        AND p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens,chat}' IS NULL
        AND (p.provider_config #> '{model_profiles,deepseek-flash}' IS NOT NULL OR
          (SELECT count(*) FROM jsonb_object_keys(p.provider_config->'model_profiles')) < 160)
      ))
      AND c.adapter_config #> '{model_profile,input_image_tokens,chat}' IS NULL
      AND EXISTS (
        SELECT 1 FROM public.routes r
        WHERE r.channel_id=c.id AND r.upstream_model='deepseek-flash'
          AND r.adapter_overrides #> '{model_profile,input_image_tokens,chat}' IS NULL
      )
    FOR UPDATE OF c
  `;
  await tx`UPDATE image_channel_upgrade SET replacement=${preset}::uuid WHERE original=${previous}::uuid`;
  const candidates = await tx<Candidate[]>`
    SELECT p.id,p.name,p.manifest,
      jsonb_set(p.provider_config, '{model_profiles}',
        COALESCE(p.provider_config->'model_profiles', '{}') ||
        jsonb_build_object('deepseek-flash',
          COALESCE(p.provider_config #> '{model_profiles,deepseek-flash}', '{}') ||
          jsonb_build_object('input_image_tokens',
            COALESCE(p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens}', '{}') ||
            builtin.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens}'
          )
        )
      ) AS provider_config
    FROM public.plugins p CROSS JOIN public.plugins builtin
    WHERE builtin.id=${preset}::uuid AND p.id IN (
      SELECT original FROM image_channel_upgrade WHERE replacement IS NULL
    )
  `;
  for (const { id: original, ...config } of candidates) {
    const replacement = crypto.randomUUID();
    const version = "migration:provider:" + replacement;
    const digest = pluginRegistrationDigest({
      ...config,
      version,
      capability: "PROVIDER",
      kind: "DECLARATIVE",
      webhook_config: null,
    });
    await tx`
      INSERT INTO public.plugins(id,name,version,digest,capability,kind,provider_config,manifest,enabled,builtin)
      VALUES(${replacement},${config.name},${version},${digest},'PROVIDER','DECLARATIVE',
        ${config.provider_config}::jsonb,${config.manifest}::jsonb,true,false)
    `;
    await tx`UPDATE image_channel_upgrade SET replacement=${replacement}::uuid WHERE original=${original}::uuid`;
  }
  await tx`ALTER TABLE public.channels DISABLE TRIGGER channel_connection_changed`;
  await tx`
    WITH revised AS (
      UPDATE public.channels c
      SET adapter_version_id=u.replacement, config_revision=c.config_revision+1, updated_at=now()
      FROM image_channel_upgrade u WHERE c.id=u.id AND c.adapter_version_id=u.original
      RETURNING c.id,c.adapter_version_id,c.config_revision
    ), batched AS (
      SELECT *, (row_number() OVER (ORDER BY id)-1)/50 AS batch FROM revised
    )
    INSERT INTO public.outbox_events(event_id,kind,payload)
    SELECT gen_random_uuid(),'catalog.channel_bindings_changed',jsonb_build_object(
      'bindings', jsonb_agg(jsonb_build_object('id',id,'adapter_version_id',adapter_version_id,
        'config_revision',config_revision,'preserve_verification',true) ORDER BY id)
    ) FROM batched GROUP BY batch ORDER BY batch
  `;
  await tx`ALTER TABLE public.channels ENABLE TRIGGER channel_connection_changed`;
}
