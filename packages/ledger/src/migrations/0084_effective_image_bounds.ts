import type { TransactionSQL } from "bun";
import {
  compileProviderBinding,
  plannedProtocol,
  renderDeclarativeEndpoint,
  type DeclarativeProviderConfig,
  type ProviderAdapterOverrides,
  type ProviderModelProfile,
} from "@gateway/ai";
import { isConversationalOperation, ModelError, type Operation } from "@gateway/ai/values";
import { pluginRegistrationDigest } from "../catalog-epoch.ts";

const model = "deepseek-flash";
const previous = "c95b898e-6927-5786-8e89-017582614b31";
const preset = "994a60e9-5cbd-5021-8b25-4e4880f8d035";
const origin = "https://api.deepseek.com";
const endpoints = {
  chat: [origin + "/chat/completions", origin + "/v1/chat/completions"],
  responses: [origin + "/responses", origin + "/v1/responses"],
  messages: [origin + "/anthropic/messages", origin + "/anthropic/v1/messages"],
};

type Bounds = NonNullable<ProviderModelProfile["input_image_tokens"]>;
type Channel = {
  id: string;
  base_url: string;
  adapter_config: ProviderAdapterOverrides;
  adapter_version_id: string;
  builtin: boolean;
  name: string;
  version: string;
  manifest: Record<string, unknown>;
  provider_config: DeclarativeProviderConfig;
  routes: { overrides: ProviderAdapterOverrides; operations: Operation[] }[];
};

function missingBounds(channel: Channel) {
  const config = channel.provider_config;
  const additions: Bounds = {};
  for (const route of channel.routes) {
    const binding = compileProviderBinding(
      {
        kind: "DECLARATIVE",
        name: channel.name,
        version: channel.version,
        config,
        source: channel.builtin ? "builtin" : "db_pinned",
        plugin_id: channel.adapter_version_id,
      },
      {
        baseUrl: channel.base_url,
        upstreamModel: model,
        channelAdapterConfig: channel.adapter_config,
        routeAdapterOverrides: route.overrides,
        requestPolicy: undefined,
      },
    );
    for (const operation of route.operations) {
      if (!isConversationalOperation(operation)) continue;
      for (const stream of [false, true]) {
        try {
          const protocol = plannedProtocol(binding, operation, stream);
          if (
            !protocol ||
            protocol === "gemini" ||
            binding.overrides.modelProfile?.input_image_tokens?.[protocol]
          )
            continue;
          if (config.usage_dialect !== (protocol === "messages" ? "anthropic" : "openai")) continue;
          const url = renderDeclarativeEndpoint(binding, config, operation, stream);
          if (!endpoints[protocol].includes(url.origin + url.pathname)) continue;
          additions[protocol] = { max_tokens_per_image: 1024, endpoints: endpoints[protocol] };
        } catch (error) {
          if (!(error instanceof ModelError)) throw error;
        }
      }
    }
  }
  return additions;
}

async function originalBounds(tx: TransactionSQL, channel: Channel): Promise<Bounds> {
  if (!channel.version.startsWith("migration:provider:")) return {};
  const rows = await tx<{ bounds: Bounds | null }[]>`
    SELECT DISTINCT p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens}' AS bounds
    FROM public.plugins p JOIN public.plugins current ON current.id=${channel.adapter_version_id}
    WHERE p.name=current.name AND p.manifest=current.manifest AND p.id<>current.id
      AND p.kind='DECLARATIVE' AND p.capability='PROVIDER' AND NOT p.builtin
      AND p.version NOT LIKE 'migration:provider:%' AND p.signature IS NULL AND p.signing_key_id IS NULL
      AND p.created_at<=current.created_at
      AND p.provider_config #> '{model_profiles,deepseek-flash,input_image_tokens,chat}' IS NULL
      AND (p.provider_config #- '{model_profiles,deepseek-flash,input_image_tokens}') =
          (current.provider_config #- '{model_profiles,deepseek-flash,input_image_tokens}')
    LIMIT 2
  `;
  return rows.length === 1 ? (rows[0]?.bounds ?? {}) : {};
}

export async function migrateEffectiveImageBounds(tx: TransactionSQL) {
  const channels = await tx<Channel[]>`
    SELECT c.id,c.adapter_config,c.adapter_version_id,c.base_url,p.builtin,p.name,p.version,p.manifest,p.provider_config,
      (SELECT jsonb_agg(jsonb_build_object('overrides',r.adapter_overrides,'operations',coalesce(r.operation_allowlist,m.operations)))
       FROM public.routes r JOIN public.models m ON m.name=r.model_name
       WHERE r.channel_id=c.id AND r.upstream_model=${model}) AS routes
    FROM public.channels c JOIN public.plugins p ON p.id=c.adapter_version_id
    WHERE c.base_url ~* '^https://api[.]deepseek[.]com(:443)?(/|$)'
      AND p.enabled AND p.capability='PROVIDER' AND p.kind='DECLARATIVE'
      AND p.signature IS NULL AND p.signing_key_id IS NULL
      AND NOT EXISTS (SELECT FROM public.plugin_revocations v WHERE v.plugin_id=p.id)
    ORDER BY c.id FOR UPDATE OF c
  `;
  const replacements = new Map<string, string>();
  const updates: { id: string; replacement: string }[] = [];
  for (const channel of channels) {
    if (!channel.routes?.length) continue;
    const profiles = channel.provider_config.model_profiles ?? {};
    const profile = profiles[model];
    if (!profile && Object.keys(profiles).length >= 160) continue;
    const additions = missingBounds(channel);
    const current = profile?.input_image_tokens;
    if (current?.chat && !channel.builtin) {
      const prior = await originalBounds(tx, channel);
      for (const key of ["messages", "responses", "gemini"] as const) {
        if (prior[key] && !current[key]) additions[key] = prior[key];
      }
    }
    const protocols = Object.keys(additions).sort();
    if (!protocols.length) continue;
    const key = [channel.adapter_version_id, ...protocols].join(":");
    let replacement = replacements.get(key);
    if (channel.adapter_version_id === previous && protocols.join() === "chat")
      replacement = preset;
    if (!replacement) {
      replacement = crypto.randomUUID();
      const revision = {
        name: channel.builtin ? "deepseek-" + protocols.join("-") : channel.name,
        version: "migration:provider:" + replacement,
        kind: "DECLARATIVE" as const,
        capability: "PROVIDER" as const,
        webhook_config: null,
        manifest: channel.manifest,
        provider_config: {
          ...channel.provider_config,
          model_profiles: {
            ...profiles,
            [model]: { ...profile, input_image_tokens: { ...current, ...additions } },
          },
        },
      };
      await tx`INSERT INTO public.plugins(id,name,version,digest,capability,kind,provider_config,manifest,enabled,builtin)
        VALUES (${replacement},${revision.name},${revision.version},${pluginRegistrationDigest(revision)},'PROVIDER','DECLARATIVE',
          ${revision.provider_config}::jsonb,${revision.manifest}::jsonb,true,false)`;
      replacements.set(key, replacement);
    }
    updates.push({ id: channel.id, replacement });
  }
  if (!updates.length) return;
  await tx`ALTER TABLE public.channels DISABLE TRIGGER channel_connection_changed`;
  await tx`
    WITH revised AS (
      UPDATE public.channels c SET adapter_version_id=u.replacement,config_revision=c.config_revision+1,updated_at=now()
      FROM unnest(${updates.map((row) => row.id)}::uuid[],${updates.map((row) => row.replacement)}::uuid[]) AS u(id,replacement)
      WHERE c.id=u.id RETURNING c.id,c.adapter_version_id,c.config_revision,true AS preserve_verification
    ), batches AS (
      SELECT revised, (row_number() OVER (ORDER BY id)-1)/50 AS batch FROM revised
    )
    INSERT INTO public.outbox_events(event_id,kind,payload)
    SELECT gen_random_uuid(),'catalog.channel_bindings_changed',jsonb_build_object('bindings',jsonb_agg(revised))
    FROM batches GROUP BY batch ORDER BY batch
  `;
  await tx`ALTER TABLE public.channels ENABLE TRIGGER channel_connection_changed`;
  await tx`UPDATE public.config_epoch SET version=version+1,updated_at=now() WHERE id=1`;
}
