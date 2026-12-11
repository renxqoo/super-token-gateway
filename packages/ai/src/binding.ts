import { joinBase } from "./provider/endpoint-url.ts";
import type {
  DeclarativeProviderConfig,
  ProviderAdapterOverrides,
  RequestPolicy,
} from "./provider/config.ts";
import { ModelError } from "./values/errors.ts";
import type { Operation, Protocol } from "./values/vocabulary.ts";
import { getProviderStreamFraming, type ProviderStreamFraming } from "./provider/stream-framing.ts";
import {
  mergeOverridesForResolved,
  type MergedProviderOverrides,
} from "./provider/request-config.ts";
import { upstreamProtocolFor } from "./provider/request.ts";
import { renderEndpointUrl, selectEndpointPath } from "./provider/declarative.ts";
import { sanitizeProviderHeaders } from "./provider/guards.ts";
import type { ResolvedProvider } from "./provider/resolved.ts";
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
