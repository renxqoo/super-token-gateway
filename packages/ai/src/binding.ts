import { joinBase } from "./provider/endpoint-url.ts";
import type {
  DeclarativeProviderConfig,
  ParameterPolicy,
  ProviderAdapterOverrides,
  RequestPolicy,
} from "./provider/config.ts";
import { ModelError } from "./values/errors.ts";
import {
  isConversationalOperation,
  type HostedToolDimension,
  type Operation,
  type Protocol,
} from "./values/vocabulary.ts";
import { getProviderStreamFraming, type ProviderStreamFraming } from "./provider/stream-framing.ts";
import {
  mergeOverridesForResolved,
  type MergedProviderOverrides,
} from "./provider/request-config.ts";
import {
  knownOutputLimitPath,
  normalizeProviderRequestParameters,
  prepareProviderPayload,
  upstreamProtocolFor,
} from "./provider/request.ts";
import { renderEndpointUrl, selectEndpointPath } from "./provider/declarative.ts";
import { sanitizeProviderHeaders } from "./provider/guards.ts";
import { hasWasmProviderHook, type ResolvedProvider } from "./provider/resolved.ts";
import { requestsExplicitReasoning } from "./protocol/request-reasoning.ts";
import { multipartPaths } from "./payload.ts";

export type ProviderTarget = {
  readonly baseUrl: string;
  readonly upstreamModel: string;
  readonly channelAdapterConfig: ProviderAdapterOverrides | undefined;
  readonly routeAdapterOverrides: ProviderAdapterOverrides | undefined;
  readonly requestPolicy: RequestPolicy | undefined;
};

export type ProviderBinding<P extends ResolvedProvider = ResolvedProvider> = {
  readonly baseUrl: string;
  readonly upstreamModel: string;
  readonly resolved: P;
  readonly overrides: MergedProviderOverrides;
  readonly streamFraming: ProviderStreamFraming;
  readonly extraHeaderEntries: readonly [string, string][];
  readonly staticEndpoints: Map<string, URL>;
  readonly upstreamProtocols: Map<string, Protocol | null>;
  readonly requestPolicy: RequestPolicy | undefined;
  readonly payloadPreservesMetering: boolean;
};

export function compileProviderBinding<P extends ResolvedProvider>(
  resolved: P,
  target: ProviderTarget,
): ProviderBinding<P> {
  const overrides = mergeOverridesForResolved(
    resolved,
    target.upstreamModel,
    target.channelAdapterConfig,
    target.routeAdapterOverrides,
  );
  const sanitized = sanitizeProviderHeaders(overrides.extra_headers);
  const extraHeaderEntries: [string, string][] = [];
  for (const [k, v] of Object.entries(sanitized)) {
    extraHeaderEntries.push([k.toLowerCase(), v]);
  }
  const cfg = resolved.kind === "DECLARATIVE" ? resolved.config : null;
  const payloadPreservesMetering =
    cfg !== null &&
    overrides.request_transforms.length === 0 &&
    !overrides.requestRules?.some((rule) => rule.body_transforms?.length) &&
    overrides.binary_response === undefined &&
    (cfg.model_field === undefined || cfg.model_field === null || cfg.model_field === "model") &&
    (cfg.stream_field === undefined || cfg.stream_field === null || cfg.stream_field === "stream");
  const policy = target.requestPolicy;
  return {
    baseUrl: target.baseUrl,
    upstreamModel: target.upstreamModel,
    resolved,
    overrides,
    extraHeaderEntries,
    streamFraming: getProviderStreamFraming(resolved.config.stream_framing),
    staticEndpoints: new Map(),
    upstreamProtocols: new Map(),
    requestPolicy: policy && Object.keys(policy).length > 0 ? policy : undefined,
    payloadPreservesMetering,
  };
}

export function plannedProtocol(
  plan: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  isStream: boolean,
): Protocol | null {
  const key = `${operation}:${isStream ? 1 : 0}`;
  const cached = plan.upstreamProtocols.get(key);
  if (cached !== undefined) return cached;
  const protocol = upstreamProtocolFor(
    plan.resolved,
    operation,
    plan.upstreamModel,
    isStream,
    plan.overrides.path_override,
    plan.overrides.query_params,
    plan.overrides.upstream_protocol,
  );
  plan.upstreamProtocols.set(key, protocol);
  return protocol;
}

export function assertProviderDestination(baseUrl: string, url: URL): void {
  if (url.origin !== new URL(baseUrl).origin) {
    throw new ModelError(
      502,
      "invalid_provider_config",
      "Upstream request escaped its configured origin",
    );
  }
}

function declarativeEndpointUrl(
  binding: ProviderBinding<ResolvedProvider>,
  config: DeclarativeProviderConfig,
  operation: Operation,
  isStream: boolean,
): URL {
  return renderEndpointUrl({
    baseUrl: binding.baseUrl,
    config,
    operation,
    upstreamModel: binding.upstreamModel,
    isStream,
    ...(binding.overrides.path_override ? { pathOverride: binding.overrides.path_override } : {}),
    extraQuery: binding.overrides.query_params,
  });
}

export function renderDeclarativeEndpoint(
  binding: ProviderBinding<ResolvedProvider>,
  config: DeclarativeProviderConfig,
  operation: Operation,
  isStream: boolean,
): URL {
  try {
    return declarativeEndpointUrl(binding, config, operation, isStream);
  } catch (err) {
    throw new ModelError(
      502,
      "provider_adapter_failed",
      err instanceof Error ? err.message : "Failed to render provider endpoint URL",
    );
  }
}

export function renderMultipartEndpoint(
  binding: ProviderBinding<ResolvedProvider>,
  operation: keyof typeof multipartPaths,
  isStream: boolean,
): URL {
  const { resolved, overrides } = binding;
  if (
    resolved.kind === "DECLARATIVE" &&
    (resolved.config.endpoints[operation] ||
      resolved.config.endpoints.default ||
      overrides.path_override)
  ) {
    return renderDeclarativeEndpoint(binding, resolved.config, operation, isStream);
  }
  return joinBase(
    binding.baseUrl,
    selectEndpointPath(overrides.path_override, isStream) ?? multipartPaths[operation],
  );
}

function tryPlannedProtocol(
  binding: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  isStream: boolean,
): Protocol | null {
  try {
    return plannedProtocol(binding, operation, isStream);
  } catch {
    return null;
  }
}

function outputRangeMinimum(policy: ParameterPolicy | undefined, path: string): number {
  const bound = policy?.parameter_ranges?.[path]?.minimum;
  return typeof bound === "number" && Number.isFinite(bound) && bound > 0 ? Math.ceil(bound) : 0;
}

export function bindingEnforcesOutputBound(
  binding: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  isStream: boolean,
): boolean {
  if (operation === "completions") {
    return binding.resolved.config.base_dialect !== "passthrough";
  }
  if (!isConversationalOperation(operation)) return false;
  return tryPlannedProtocol(binding, operation, isStream) !== null;
}

export function bindingMinOutputTokens(
  binding: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  isStream: boolean,
  body: Record<string, unknown>,
  outputBound = Number.MAX_SAFE_INTEGER,
): number {
  if (!isConversationalOperation(operation)) return 0;
  const upstreamProtocol = tryPlannedProtocol(binding, operation, isStream);
  if (!upstreamProtocol) return 0;
  const { resolved, overrides: merged, requestPolicy } = binding;
  const { modelProfile } = merged;
  const routePolicy = requestPolicy?.upstream?.[upstreamProtocol];
  const providerPolicy = modelProfile?.parameters?.[upstreamProtocol];
  const hasRanges =
    routePolicy?.parameter_ranges !== undefined || providerPolicy?.parameter_ranges !== undefined;
  const reasoningProfile =
    modelProfile?.reasoning_by_protocol?.[upstreamProtocol] ?? modelProfile?.reasoning;
  const needsReasoning =
    reasoningProfile?.kind === "budget" &&
    reasoningProfile.minimum > 0 &&
    (upstreamProtocol === "gemini" || upstreamProtocol === "messages");
  if (!hasRanges && !needsReasoning) return 0;
  let effectiveBody = body;
  if (modelProfile?.request_aliases?.[operation]?.length) {
    try {
      effectiveBody =
        normalizeProviderRequestParameters(
          resolved,
          modelProfile,
          operation,
          upstreamProtocol,
          body,
          requestPolicy,
        )?.body ?? body;
    } catch {}
  }
  let min = 0;
  if (hasRanges) {
    let wire = operation === upstreamProtocol ? effectiveBody : {};
    if (
      merged.request_transforms.length ||
      merged.requestRules?.some((rule) => rule.body_transforms?.length)
    ) {
      wire = prepareProviderPayload({
        resolved,
        merged,
        operation,
        upstreamProtocol,
        upstreamModel: binding.upstreamModel,
        clientBody: body,
        isStream,
        outputBound,
        conversionMode: requestPolicy?.conversion_mode ?? "strict",
        ...(requestPolicy && { requestPolicy }),
      }).payload;
    }
    const outputPath = knownOutputLimitPath(wire, upstreamProtocol);
    min = Math.max(
      outputRangeMinimum(routePolicy, outputPath),
      outputRangeMinimum(providerPolicy, outputPath),
    );
  }
  if (needsReasoning && requestsExplicitReasoning(operation, effectiveBody)) {
    min = Math.max(min, reasoningProfile.minimum + 1);
  }
  return min;
}

export function bindingExtractsHostedTool(
  binding: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  toolDim: HostedToolDimension,
  isStream?: boolean,
): boolean {
  const { resolved, overrides } = binding;
  if (resolved.kind === "WASM") {
    if (!resolved.config.grants?.includes("extract_usage")) return false;
    if (isStream === true) return hasWasmProviderHook(resolved, "adapt_stream_event");
    if (isStream === false) return hasWasmProviderHook(resolved, "adapt_response");
    return (
      hasWasmProviderHook(resolved, "adapt_response") &&
      hasWasmProviderHook(resolved, "adapt_stream_event")
    );
  }
  if (overrides.usage_aliases.some((alias) => alias.target === toolDim)) return true;
  const upstreamProto = tryPlannedProtocol(binding, operation, isStream ?? false);
  const usageDialect = resolved.config.usage_dialect;
  if (upstreamProto === "responses" && usageDialect === "openai") return true;
  if (
    upstreamProto === "messages" &&
    usageDialect === "anthropic" &&
    toolDim !== "file_search_calls"
  ) {
    return true;
  }
  return false;
}

export function bindingPartitionsCacheWrites(binding: ProviderBinding<ResolvedProvider>): boolean {
  const dialect = binding.resolved.config.usage_dialect;
  return (
    dialect === "anthropic" ||
    (dialect === "openai" && binding.overrides.usage_cache_partition?.writes !== undefined)
  );
}

export function bindingUsesSharedConversion(
  binding: ProviderBinding<ResolvedProvider>,
  operation: Operation,
  isStream: boolean,
): boolean {
  if (binding.resolved.kind === "WASM" && binding.resolved.config.request_input === "client") {
    return false;
  }
  const protocol = tryPlannedProtocol(binding, operation, isStream);
  return protocol !== null && protocol !== operation;
}
