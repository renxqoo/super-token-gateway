import type { Protocol } from "@gateway/ai/values";
import type { UpstreamRequestPlan } from "@gateway/ai";
import type { ConfigSnapshot, RouteRecord } from "@gateway/ledger";
import { invokeTokenizer } from "@gateway/plugin-engine";
import type { ProxyDependencies } from "./types.ts";

export function resolveTokenizerBinding(
  snapshot: Pick<ConfigSnapshot, "plugins" | "revokedPlugins">,
  route: Pick<RouteRecord, "adapter_overrides" | "upstream_model">,
  provider: string,
  protocol: Protocol | null,
) {
  const binding = route.adapter_overrides?.tokenizer;
  if (!binding) return;
  const plugin = snapshot.plugins.get(binding.plugin_id);
  if (
    !plugin?.enabled ||
    plugin.capability !== "TOKENIZER" ||
    snapshot.revokedPlugins.has(plugin.id)
  )
    return { binding, fallback: "revision_unavailable" as const };
  const profile = plugin.manifest.tokenizer as Record<string, unknown> | undefined;
  if (
    profile?.provider !== provider ||
    profile.upstream_model !== route.upstream_model ||
    profile.protocol !== protocol
  )
    return { binding, fallback: "profile_mismatch" as const };
  return { binding, plugin };
}

export function countPinnedTokenizerInput(
  deps: Pick<ProxyDependencies, "getTokenizerExecutor" | "snapshot" | "config">,
  snap: ConfigSnapshot,
  route: Pick<RouteRecord, "adapter_overrides" | "upstream_model">,
  prepared: UpstreamRequestPlan | null,
  tenantId: string,
  signal: AbortSignal,
): Promise<number | undefined> | undefined {
  if (
    !prepared ||
    prepared.inputTokenEstimate?.mediaEstimateTokens !== 0 ||
    !prepared.upstreamProtocol
  )
    return;
  const pinned = resolveTokenizerBinding(
    snap,
    route,
    prepared.resolvedProvider.name,
    prepared.upstreamProtocol,
  );
  if (pinned?.binding.mode !== "billing" || !pinned.plugin) return;
  const executor = deps.getTokenizerExecutor?.();
  if (!executor) return;
  const deadline = AbortSignal.any([
    AbortSignal.timeout(75),
    signal,
    deps.snapshot.pluginRevisionSignal(pinned.plugin.id),
  ]);
  return invokeTokenizer(
    executor,
    pinned.plugin,
    {
      scope: "completed",
      request:
        typeof prepared.body === "string" ? prepared.body : new TextDecoder().decode(prepared.body),
    },
    {
      signingKey: deps.config.pluginSigningPublicKeyPem,
      tenantId,
      signal: deadline,
    },
  ).then(
    ({ input_tokens }) => input_tokens || undefined,
    () => {
      signal.throwIfAborted();
      return undefined;
    },
  );
}
