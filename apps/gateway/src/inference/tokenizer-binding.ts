import { canonical } from "@gateway/kernel";
import { observedPromptCacheTokens } from "./attempt/usage.ts";
import type { Protocol, Usage } from "@gateway/ai/values";
import { isPlainTextChatRequest, type UpstreamRequestPlan } from "@gateway/ai";
import type { ConfigSnapshot, RouteRecord, InferenceAttemptDiagnostic } from "@gateway/ledger";
import { invokeTokenizer } from "@gateway/plugin-engine";
import type { HydratedCandidate } from "../proxy-state.ts";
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
    prepared.inputMeasurement?.mediaEstimateTokens !== 0 ||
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

type BoundDecision = NonNullable<
  NonNullable<InferenceAttemptDiagnostic["input_reservation"]>["tokenizer_bound"]
>;
type ApprovedBound = Extract<BoundDecision, { tokens: number }>;
const checked = new WeakMap<
  NonNullable<UpstreamRequestPlan["inputMeasurement"]>,
  { body: string; decision: BoundDecision }
>();

function readBody(plan: UpstreamRequestPlan) {
  return typeof plan.body === "string" ? plan.body : new TextDecoder().decode(plan.body);
}

function matchBound(
  deps: Pick<ProxyDependencies, "snapshot" | "config">,
  snap: ConfigSnapshot,
  { route, channel }: HydratedCandidate,
  prepared: UpstreamRequestPlan | null,
): BoundDecision | undefined {
  const proof = deps.config.tokenizerReservationBounds?.find(
    (record) => record.routeId === route.id,
  );
  if (!proof || !prepared) return;
  const provider = prepared.resolvedProvider.name;
  const pinned = resolveTokenizerBinding(snap, route, provider, prepared.upstreamProtocol);
  if (!pinned?.plugin) return { fallback: pinned?.fallback ?? "revision_unavailable" };
  const plugin = pinned.plugin;
  const profile = plugin.manifest.tokenizer as Record<string, unknown>;
  if (
    pinned.binding.mode !== "billing" ||
    !deps.config.pluginSigningPublicKeyPem ||
    !plugin.signature ||
    channel.id !== proof.channelId ||
    channel.config_revision !== proof.channelRevision ||
    channel.connection_revision !== proof.connectionRevision ||
    channel.adapter_version_id !== proof.adapterVersionId ||
    route.upstream_model !== proof.upstreamModel ||
    provider !== proof.provider ||
    plugin.id !== proof.pluginId ||
    plugin.digest !== proof.digest ||
    profile.model_revision !== proof.modelRevision ||
    profile.template_sha256 !== proof.templateSha256
  )
    return { fallback: "profile_mismatch" };
  if (deps.snapshot.pluginRevisionSignal(plugin.id).aborted)
    return { fallback: "revision_unavailable" };
  if (
    prepared.resolvedProvider.kind !== "DECLARATIVE" ||
    prepared.upstreamProtocol !== "chat" ||
    prepared.usageDialect !== "openai" ||
    prepared.tokenCount ||
    prepared.inputMeasurement?.reservationBasis !== "wire" ||
    prepared.inputMeasurement.wireTokens === undefined ||
    prepared.inputMeasurement?.mediaEstimateTokens !== 0 ||
    Object.keys(route.adapter_overrides).some(
      (key) => key !== "tokenizer" && key !== "usage_cache_partition",
    ) ||
    !isPlainTextChatRequest(readBody(prepared), route.upstream_model)
  )
    return { fallback: "unsupported_request" };
  const count = prepared.inputMeasurement.tokenizerInputTokens;
  if (
    !count ||
    !Number.isSafeInteger(proof.maxExtraTokens) ||
    proof.maxExtraTokens < 0 ||
    !Number.isSafeInteger(count + proof.maxExtraTokens)
  )
    return { fallback: "count_unavailable" };
  return {
    proof_id: new Bun.CryptoHasher("sha256").update(canonical(proof)).digest("hex"),
    tokens: count + proof.maxExtraTokens,
    max_extra_tokens: proof.maxExtraTokens,
    plugin_id: plugin.id,
    model_revision: proof.modelRevision,
    template_sha256: proof.templateSha256,
  };
}

export async function checkTokenizerBound(
  deps: ProxyDependencies,
  snap: ConfigSnapshot,
  cand: HydratedCandidate,
  plan: UpstreamRequestPlan,
  signal: AbortSignal,
) {
  const estimate = plan.inputMeasurement;
  if (!estimate) return;
  let decision = matchBound(deps, snap, cand, plan);
  if (!decision) return;
  const body = readBody(plan);
  if ("tokens" in decision) {
    signal.throwIfAborted();
    try {
      if (!deps.tokenizerBounds) decision = { fallback: "check_unavailable" };
      else if (!(await deps.tokenizerBounds.allowed(decision.proof_id, signal)))
        decision = { fallback: "bound_exceeded" };
    } catch {
      decision = { fallback: "check_unavailable" };
    }
    signal.throwIfAborted();
  }
  checked.set(estimate, { body, decision });
}

export function tokenizerReservationBound(
  deps: ProxyDependencies,
  plan: UpstreamRequestPlan | null,
): BoundDecision | undefined {
  if (!plan?.inputMeasurement || !deps.config.tokenizerReservationBounds?.length) return;
  const result = checked.get(plan.inputMeasurement);
  if (!result) return;
  const { decision, body } = result;
  if ("tokens" in decision) {
    if (deps.tokenizerBounds?.stopped(decision.proof_id)) return { fallback: "bound_exceeded" };
    if (deps.snapshot.pluginRevisionSignal(decision.plugin_id).aborted)
      return { fallback: "revision_unavailable" };
    if (readBody(plan) !== body) return { fallback: "unsupported_request" };
  }
  return decision;
}

export function observeBoundUsage(
  deps: ProxyDependencies,
  bound: ApprovedBound,
  route_id: string,
  request_id: string,
) {
  return (usage: Usage | undefined) => {
    if (usage?.input_tokens === undefined) return;
    const cached = observedPromptCacheTokens(usage);
    if (cached === undefined) return;
    const observed = BigInt(usage.input_tokens) + cached;
    if (observed <= BigInt(bound.tokens)) return;
    const data = {
      proof_id: bound.proof_id,
      route_id,
      plugin_id: bound.plugin_id,
      request_id,
      bound_tokens: String(bound.tokens),
      observed_tokens: String(observed),
    };
    console.error(
      JSON.stringify({ service: "gateway", event: "tokenizer_bound_exceeded", ...data }),
    );
    return deps.tokenizerBounds?.disable(data).catch(() => {
      console.error(
        JSON.stringify({ service: "gateway", event: "tokenizer_bound_record_failed", ...data }),
      );
    });
  };
}
