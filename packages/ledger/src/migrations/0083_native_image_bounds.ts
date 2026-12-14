import type { TransactionSQL } from "bun";
import type { DeclarativeProviderConfig } from "@gateway/ai";
import { pluginRegistrationDigest } from "../catalog-epoch.ts";

const model = "deepseek-flash";
const endpoints = {
  messages: [
    "https://api.deepseek.com/anthropic/messages",
    "https://api.deepseek.com/anthropic/v1/messages",
  ],
  responses: ["https://api.deepseek.com/responses", "https://api.deepseek.com/v1/responses"],
};

type Adapter = {
  id: string;
  name: string;
  builtin: boolean;
  manifest: Record<string, unknown>;
  provider_config: DeclarativeProviderConfig;
  protocol: keyof typeof endpoints;
  channels: string[];
};

export async function migrateNativeImageBounds(tx: TransactionSQL): Promise<void> {
  const adapters = await tx<Adapter[]>`
    WITH eligible AS (
      SELECT c.id, c.adapter_version_id,
        CASE
          WHEN c.base_url ~* '^https://api[.]deepseek[.]com(:443)?/anthropic(/v1)?/?$'
            AND p.provider_config->>'usage_dialect'='anthropic' THEN 'messages'
          WHEN c.base_url ~* '^https://api[.]deepseek[.]com(:443)?(/v1)?/?$'
            AND p.provider_config->>'usage_dialect'='openai' THEN 'responses'
        END AS protocol, c.adapter_config
      FROM public.channels c JOIN public.plugins p ON p.id=c.adapter_version_id
      WHERE p.enabled AND p.capability='PROVIDER' AND p.kind='DECLARATIVE'
        AND p.signature IS NULL AND p.signing_key_id IS NULL
        AND NOT EXISTS(SELECT 1 FROM public.plugin_revocations v WHERE v.plugin_id=p.id)
        AND c.base_url ~* '^https://api[.]deepseek[.]com(:443)?(/|$)'
      FOR UPDATE OF c
    )
    SELECT p.id,p.name,p.builtin,p.manifest,p.provider_config,e.protocol,array_agg(e.id ORDER BY e.id) AS channels
    FROM eligible e JOIN public.plugins p ON p.id=e.adapter_version_id
    WHERE e.protocol IS NOT NULL
      AND e.adapter_config #> ARRAY['model_profile','input_image_tokens',e.protocol] IS NULL
      AND EXISTS (
        SELECT 1 FROM public.routes r JOIN public.models m ON m.name=r.model_name
        CROSS JOIN LATERAL (
          SELECT COALESCE(r.adapter_overrides->'path_override', e.adapter_config->'path_override',
            p.provider_config #> ARRAY['endpoints',e.protocol], p.provider_config #> '{endpoints,default}') AS template
        ) target
        WHERE r.channel_id=e.id AND r.upstream_model=${model}
          AND COALESCE(r.adapter_overrides->>'upstream_protocol',e.adapter_config->>'upstream_protocol',
              target.template->>'protocol', e.protocol)=e.protocol
          AND ('/' || e.protocol) = ANY(ARRAY[
            regexp_replace(COALESCE(target.template->>'path',target.template #>> '{}'), '^/v1/', '/'),
            regexp_replace(target.template->>'stream_path','^/v1/', '/')
          ])
          AND e.protocol=ANY(COALESCE(r.operation_allowlist,m.operations))
          AND r.adapter_overrides #> ARRAY['model_profile','input_image_tokens',e.protocol] IS NULL
      )
    GROUP BY p.id,e.protocol
  `;
  if (!adapters.length) return;
  await tx`ALTER TABLE public.channels DISABLE TRIGGER channel_connection_changed`;
  for (const { id, name, builtin, manifest, provider_config, protocol, channels } of adapters) {
    const profiles = provider_config.model_profiles ?? {};
    const profile = profiles[model];
    if (
      profile?.input_image_tokens?.[protocol] ||
      profiles["*"]?.input_image_tokens?.[protocol] ||
      (!profile && Object.keys(profiles).length >= 160)
    )
      continue;
    const replacement = crypto.randomUUID();
    const revision = {
      name: builtin ? "deepseek-" + protocol : name,
      version: "migration:provider:" + replacement,
      kind: "DECLARATIVE" as const,
      capability: "PROVIDER" as const,
      webhook_config: null,
      manifest,
      provider_config: {
        ...provider_config,
        model_profiles: {
          ...profiles,
          [model]: {
            ...profile,
            input_image_tokens: {
              ...profile?.input_image_tokens,
              [protocol]: { max_tokens_per_image: 1024, endpoints: endpoints[protocol] },
            },
          },
        },
      },
    };
    await tx`
      INSERT INTO public.plugins(id,name,version,digest,capability,kind,provider_config,manifest,enabled,builtin)
      VALUES (${replacement},${revision.name},${revision.version},${pluginRegistrationDigest(revision)},'PROVIDER','DECLARATIVE',
        ${revision.provider_config}::jsonb,${manifest}::jsonb,true,false)
    `;
    for (let start = 0; start < channels.length; start += 50) {
      await tx`
        WITH revised AS (
          UPDATE public.channels SET adapter_version_id=${replacement}, config_revision=config_revision+1, updated_at=now()
          WHERE id=ANY(${channels.slice(start, start + 50)}::uuid[]) AND adapter_version_id=${id}
          RETURNING id,adapter_version_id,config_revision,true AS preserve_verification
        )
        INSERT INTO public.outbox_events(event_id,kind,payload)
        SELECT gen_random_uuid(),'catalog.channel_bindings_changed',jsonb_build_object('bindings',jsonb_agg(revised ORDER BY id))
        FROM revised HAVING count(*)>0
      `;
    }
  }
  await tx`ALTER TABLE public.channels ENABLE TRIGGER channel_connection_changed`;
  await tx`UPDATE public.config_epoch SET version=version+1,updated_at=now() WHERE id=1`;
}
