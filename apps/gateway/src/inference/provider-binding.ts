import { GatewayError } from "@gateway/contracts";
import { canonical } from "@gateway/kernel";
import type { ChannelRecord, ConfigSnapshot, PluginRecord, RouteRecord } from "@gateway/ledger";
import {
  annotateProviderParameterError,
  assertProviderDestination,
  bindingUsesSharedConversion,
  compileProviderBinding,
  declaresProviderOperation,
  inspectMeteredRequestSignals,
  isChatReasoningField,
  isMultipartOperation,
  isProviderRuleHeader,
  normalizeProviderRequestParameters,
  plannedProtocol,
  prepareProviderPayload,
  renderDeclarativeEndpoint,
  renderMultipartEndpoint,
  resolveModelListProbe,
  supportsProviderTaskQuery,
  type AuthSchemeConfig,
  type ProviderAdapterOverrides,
  type ProviderBinding,
  type WasmProviderHooks,
} from "@gateway/ai";
import {
  ModelError,
  type Operation,
  type Protocol,
  isConversationalOperation,
} from "@gateway/ai/values";
import {
  createWasmProviderHooks,
  resolvePinnedProviderPlugin,
  verifyPluginIntegrity,
  type PinnedProvider,
  type ProviderPlugin,
  type WasmProviderRuntime,
  type WasmRuntimeExecutor,
} from "@gateway/plugin-engine";

type CachedBinding = {
  readonly snapshot: Pick<ConfigSnapshot, "plugins">;
  readonly channel: ChannelRecord;
  readonly binding: ProviderBinding<PinnedProvider>;
};

type CachedHooks = {
  readonly executor: WasmProviderRuntime["executor"];
  readonly signingPublicKeyPem: string | undefined;
  readonly hooks: WasmProviderHooks;
};

type AdaptiveRouteProfileResult = {
  readonly compatibility: string;
  readonly revision: string;
};

type CachedAdaptiveProfile = {
  readonly snapshot: ConfigSnapshot;
  readonly channel: ChannelRecord;
  stream?: AdaptiveRouteProfileResult | null;
  unary?: AdaptiveRouteProfileResult | null;
};

const bindings = new WeakMap<RouteRecord, CachedBinding>();
const adaptiveProfiles = new WeakMap<RouteRecord, CachedAdaptiveProfile>();
const hooksByPlugin = new WeakMap<PluginRecord, CachedHooks>();

export function compileRouteBinding(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: Pick<RouteRecord, "upstream_model" | "adapter_overrides" | "request_policy">,
): ProviderBinding<PinnedProvider> | undefined {
  const resolved = resolvePinnedProviderPlugin(channel.adapter_version_id, snapshot);
  if (!resolved) return undefined;
  return compileProviderBinding(resolved, {
    baseUrl: channel.base_url,
    upstreamModel: route.upstream_model,
    channelAdapterConfig: channel.adapter_config,
    routeAdapterOverrides: route.adapter_overrides,
    requestPolicy: route.request_policy,
  });
}

export function routeBinding(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
): ProviderBinding<PinnedProvider> | undefined {
  const cached = bindings.get(route);
  if (cached && cached.channel === channel && cached.snapshot === snapshot) return cached.binding;
  const binding = compileRouteBinding(snapshot, channel, route);
  if (binding) bindings.set(route, { snapshot, channel, binding });
  return binding;
}

export function tryRouteBinding(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
): ProviderBinding<PinnedProvider> | undefined {
  try {
    return routeBinding(snapshot, channel, route);
  } catch {
    return undefined;
  }
}

export function bindProvider(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
): ProviderBinding<PinnedProvider> {
  const binding = routeBinding(snapshot, channel, route);
  if (binding) return binding;
  throw new ModelError(
    503,
    "provider_plugin_unavailable",
    `Provider plugin unavailable for channel ${channel.id}`,
  );
}

export function providerHooks(
  provider: ProviderPlugin,
  runtime: WasmProviderRuntime,
): WasmProviderHooks | undefined {
  if (provider.kind !== "WASM") return undefined;
  const cached = hooksByPlugin.get(provider.plugin);
  if (
    cached &&
    cached.executor === runtime.executor &&
    cached.signingPublicKeyPem === runtime.signingPublicKeyPem
  )
    return cached.hooks;
  const hooks = createWasmProviderHooks(provider, runtime);
  hooksByPlugin.set(provider.plugin, {
    executor: runtime.executor,
    signingPublicKeyPem: runtime.signingPublicKeyPem,
    hooks,
  });
  return hooks;
}

export function normalizeRoutePricingInput(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  stream: boolean,
  body: Record<string, unknown>,
): Record<string, unknown> {
  if (!isConversationalOperation(operation)) return body;
  const plan = bindProvider(snapshot, channel, route);
  const profile = plan.overrides.modelProfile;
  if (!profile?.request_aliases?.[operation]?.length) return body;
  const upstreamProtocol = plannedProtocol(plan, operation, stream);
  try {
    return (
      normalizeProviderRequestParameters(
        plan.resolved,
        profile,
        operation,
        upstreamProtocol,
        body,
        plan.requestPolicy,
      )?.body ?? body
    );
  } catch (error) {
    throw annotateProviderParameterError(
      error,
      operation,
      upstreamProtocol,
      plan.resolved.plugin_id,
      "request_prepare",
    );
  }
}

export function dispatchedPricingSignals(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  stream: boolean,
  body: Record<string, unknown>,
  outputBound?: number,
) {
  const binding = bindProvider(snapshot, channel, route);
  if (binding.resolved.kind !== "DECLARATIVE") return undefined;
  const conversational = isConversationalOperation(operation);
  if (
    conversational &&
    !binding.overrides.requestRules?.some(
      (rule) =>
        Boolean(rule.body_transforms?.length) &&
        (rule.operation === undefined || rule.operation === operation) &&
        (rule.upstreamModel === undefined || rule.upstreamModel === route.upstream_model),
    )
  )
    return undefined;
  const protocol = conversational ? plannedProtocol(binding, operation, stream) : null;
  const { pricingInput } = prepareProviderPayload({
    resolved: binding.resolved,
    merged: binding.overrides,
    operation,
    upstreamProtocol: protocol,
    upstreamModel: binding.upstreamModel,
    clientBody: body,
    isStream: stream,
    projectPricingInput: true,
    ...(outputBound !== undefined && { outputBound }),
    conversionMode: binding.requestPolicy?.conversion_mode ?? "strict",
    ...(binding.requestPolicy && { requestPolicy: binding.requestPolicy }),
  });
  if (pricingInput) return inspectMeteredRequestSignals(pricingInput, protocol ?? operation);
}

export function resolveRouteUpstreamProtocol(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  isStream: boolean,
): Protocol | null {
  try {
    return plannedProtocol(bindProvider(snapshot, channel, route), operation, isStream);
  } catch {
    return null;
  }
}

export function usesSharedMessageConversion(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord | undefined,
  route: RouteRecord,
  operation: Operation,
  stream: boolean,
): boolean {
  if (!channel) return false;
  const binding = tryRouteBinding(snapshot, channel, route);
  return binding !== undefined && bindingUsesSharedConversion(binding, operation, stream);
}

export function adaptiveRouteProfile(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  isStream: boolean,
): AdaptiveRouteProfileResult | undefined {
  let entry = adaptiveProfiles.get(route);
  if (!entry || entry.snapshot !== snapshot || entry.channel !== channel) {
    entry = { snapshot, channel };
    adaptiveProfiles.set(route, entry);
  }
  const slot = isStream ? "stream" : "unary";
  const cached = entry[slot];
  if (cached !== undefined) return cached ?? undefined;
  try {
    const plan = bindProvider(snapshot, channel, route);
    const { resolved, overrides, extraHeaderEntries } = plan;
    const declarative = resolved.kind === "DECLARATIVE" ? resolved.config : null;
    const endpoint = declarative?.endpoints.chat ?? declarative?.endpoints.default;
    const compatibility = new Bun.CryptoHasher("sha256")
      .update(
        canonical({
          protocol: plannedProtocol(plan, "chat", isStream),
          usageDialect: resolved.config.usage_dialect,
          streamFraming: resolved.config.stream_framing ?? "sse",
          includeStreamUsage: declarative?.include_stream_usage_option ?? false,
          wasmDigest: resolved.kind === "WASM" ? resolved.plugin.digest : null,
          wasmRequestInput:
            resolved.kind === "WASM" ? (resolved.config.request_input ?? null) : null,
          modelField: declarative?.model_field === undefined ? "model" : declarative.model_field,
          streamField:
            declarative?.stream_field === undefined ? "stream" : declarative.stream_field,
          reasoningField: declarative?.reasoning_field ?? null,
          query: {
            ...endpoint?.query,
            ...(isStream ? endpoint?.stream_query : {}),
            ...overrides.query_params,
          },
          headers: Object.fromEntries(extraHeaderEntries),
          requestTransforms: overrides.request_transforms,
          ...(overrides.requestRules && { requestRules: overrides.requestRules }),
          modelProfile: overrides.modelProfile ?? null,
          responseTransforms: overrides.response_transforms,
          usageAliases: overrides.usage_aliases,
          usageCachePartition: overrides.usage_cache_partition ?? null,
          requestPolicy: route.request_policy,
          pipeline: route.plugin_pipeline
            .filter((step) => step.enabled !== false)
            .map((step) => ({
              ...step,
              digest: snapshot.plugins.get(step.plugin_id)?.digest ?? null,
            })),
        }),
      )
      .digest("hex");
    const revision = new Bun.CryptoHasher("sha256")
      .update(
        canonical({
          compatibility,
          baseUrl: channel.base_url,
          account: channel.account_id,
          endpoint: endpoint ?? null,
          providerVersion: resolved.version,
          provider: resolved.plugin.digest,
          upstreamModel: route.upstream_model,
          channelAdapter: channel.adapter_config,
          routeAdapter: route.adapter_overrides,
        }),
      )
      .digest("hex");
    const result = Object.freeze({ compatibility, revision });
    entry[slot] = result;
    return result;
  } catch {
    entry[slot] = null;
    return undefined;
  }
}

export function assertCompatibleProviderOverrides(
  resolved: ProviderPlugin,
  overrides: ProviderAdapterOverrides | undefined,
): void {
  if (!overrides) return;
  if (
    overrides.request_rules?.some((rule) =>
      Object.keys(rule.headers ?? {}).some(
        (header) => !isProviderRuleHeader(header, resolved.config.auth),
      ),
    )
  ) {
    throw new GatewayError(
      400,
      "validation_error",
      "Conditional request rules cannot change the provider authentication headers",
    );
  }
  if (
    overrides.messages_compat &&
    (resolved.kind !== "DECLARATIVE" || !isChatReasoningField(resolved.config.reasoning_field))
  ) {
    throw new GatewayError(
      400,
      "validation_error",
      "messages_compat requires a declarative provider with a single-segment reasoning_field",
    );
  }
}

export function validateRouteBinding(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  options: {
    validateCredentials: (auth: AuthSchemeConfig) => void;
    wasmExecutor: WasmRuntimeExecutor | null;
    signingPublicKeyPem: string | undefined;
  },
): void {
  const binding = bindProvider(snapshot, channel, route);
  const { resolved, overrides } = binding;
  if (channel.adapter_version_id && snapshot.revokedPlugins.has(channel.adapter_version_id)) {
    throw new Error("Provider revision is revoked");
  }
  assertCompatibleProviderOverrides(resolved, channel.adapter_config);
  assertCompatibleProviderOverrides(resolved, route.adapter_overrides);
  options.validateCredentials(resolved.config.auth);
  const probeAuth = resolveModelListProbe(resolved, channel.adapter_config)?.auth;
  if (probeAuth) options.validateCredentials(probeAuth);
  if (route.operations.includes("videos") && !supportsProviderTaskQuery(resolved.config))
    throw new Error("Video adapter does not query by task ID");
  if (resolved.kind === "WASM") {
    if (
      !options.wasmExecutor ||
      !verifyPluginIntegrity(resolved.plugin, options.signingPublicKeyPem).ok
    ) {
      throw new Error("WASM provider is unavailable");
    }
  }
  for (const operation of route.operations) {
    if (isMultipartOperation(operation)) {
      assertProviderDestination(
        channel.base_url,
        renderMultipartEndpoint(binding, operation, false),
      );
      continue;
    }
    if (resolved.kind === "WASM") continue;
    if (!declaresProviderOperation(resolved.config, operation, overrides.path_override)) {
      throw new Error("Provider endpoint is not declared");
    }
    const endpoint = resolved.config.endpoints[operation] ?? resolved.config.endpoints.default;
    const override = overrides.path_override;
    const canStream =
      endpoint?.stream_path || (typeof override === "object" && override.stream_path);
    for (const isStream of canStream ? [false, true] : [false]) {
      const url = renderDeclarativeEndpoint(binding, resolved.config, operation, isStream);
      assertProviderDestination(channel.base_url, url);
    }
  }
}
