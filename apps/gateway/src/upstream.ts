import { supportsProviderTaskQuery } from "@gateway/ledger";
import { GatewayError, type RequestPolicy } from "@gateway/contracts";
import { canonical, type Operation, type Protocol } from "@gateway/kernel";
import type {
  ChannelRecord,
  ConfigSnapshot,
  DeclarativeProviderConfig,
  RouteRecord,
} from "@gateway/ledger";
import {
  getProviderStreamFraming,
  invokeWasmProviderRequest,
  isConversationalOperation,
  mergeOverridesForResolved,
  normalizeProviderRequestParameters,
  prepareProviderPayload,
  prepareWasmProviderPayload,
  upstreamProtocolFor,
  validateProviderPayload,
  type MergedProviderOverrides,
  renderEndpointUrl,
  resolvePinnedProviderPlugin,
  sanitizeProviderHeaders,
  selectEndpointPath,
  verifyPluginIntegrity,
  WasmCapacityError,
  WasmPluginFaultError,
  type PinnedProvider,
  type ProviderStreamFraming,
  type ResolvedProvider,
  type WasmRuntimeExecutor,
} from "@gateway/plugin-engine";
import { stringifyExact, validateRequestPolicy } from "@gateway/protocol";
import { validateMeteredRequest, type MeteredValidationOptions } from "./request-metering.ts";
import {
  applyAuthToRequest,
  isValidHttpHeaderValue,
  validateAuthCredentials,
  type VertexTokens,
} from "@gateway/runtime";
import {
  type PreparedUpstreamRequest,
  joinBase,
  encodeMultipartWithModel,
  isMultipartOperation,
  multipartPaths,
  declaresProviderOperation,
} from "./upstream-payload.ts";

import { estimateTextInputForProtocol } from "./upstream-input-estimate.ts";
import { annotateProviderParameterError } from "./provider-parameter-diagnostics.ts";

const encoder = new TextEncoder();

type CachedProviderPlan = {
  snapshot: Pick<ConfigSnapshot, "plugins">;
  channel: ChannelRecord;
  resolved: PinnedProvider;
  overrides: MergedProviderOverrides;
  streamFraming: ProviderStreamFraming;
  extraHeaderEntries: readonly [string, string][];
  staticEndpoints: Map<string, URL>;
  upstreamProtocols: Map<string, Protocol | null>;
  requestPolicy: RequestPolicy | undefined;
  payloadPreservesMetering: boolean;
  authHeaderKey: string | null;
  authPrefix: string;
  lastSecret: string | undefined;
  lastSecretValid: boolean;
  lastAuthValue: string;
};

const providerPlans = new WeakMap<RouteRecord, CachedProviderPlan>();

function getProviderPlan(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
): CachedProviderPlan {
  const cached = providerPlans.get(route);
  if (cached && cached.channel === channel && cached.snapshot === snapshot) return cached;
  const resolved = channel.provider_plugin_id
    ? resolvePinnedProviderPlugin(channel.provider_plugin_id, snapshot)
    : null;
  if (!resolved) {
    throw new GatewayError(
      503,
      "provider_plugin_unavailable",
      `Provider plugin unavailable for channel ${channel.kind}`,
    );
  }
  const overrides = mergeOverridesForResolved(
    resolved,
    route.upstream_model,
    channel.adapter_config,
    route.adapter_overrides,
  );
  const sanitized = sanitizeProviderHeaders(overrides.extra_headers);
  const extraHeaderEntries: [string, string][] = [];
  for (const [k, v] of Object.entries(sanitized)) {
    extraHeaderEntries.push([k.toLowerCase(), v]);
  }
  const auth = resolved.config.auth;
  const authHeaderKey =
    auth.scheme === "bearer"
      ? "authorization"
      : auth.scheme === "header"
        ? auth.header_name.toLowerCase()
        : null;
  const authPrefix =
    auth.scheme === "bearer" ? "Bearer " : auth.scheme === "header" ? (auth.prefix ?? "") : "";
  const cfg = resolved.kind === "DECLARATIVE" ? resolved.config : null;
  const payloadPreservesMetering =
    cfg !== null &&
    overrides.request_transforms.length === 0 &&
    (cfg.model_field === undefined || cfg.model_field === null || cfg.model_field === "model") &&
    (cfg.stream_field === undefined || cfg.stream_field === null || cfg.stream_field === "stream");
  const plan: CachedProviderPlan = {
    snapshot,
    channel,
    resolved,
    overrides,
    extraHeaderEntries,
    streamFraming: getProviderStreamFraming(resolved.config.stream_framing),
    staticEndpoints: new Map(),
    upstreamProtocols: new Map(),
    requestPolicy:
      route.request_policy && Object.keys(route.request_policy).length > 0
        ? route.request_policy
        : undefined,
    payloadPreservesMetering,
    authHeaderKey,
    authPrefix,
    lastSecret: undefined,
    lastSecretValid: true,
    lastAuthValue: "",
  };
  providerPlans.set(route, plan);
  return plan;
}

function getPlannedProtocol(
  plan: CachedProviderPlan,
  operation: Operation,
  upstreamModel: string,
  isStream: boolean,
): Protocol | null {
  const key = `${operation}:${isStream ? 1 : 0}`;
  const cached = plan.upstreamProtocols.get(key);
  if (cached !== undefined) return cached;
  const protocol = upstreamProtocolFor(
    plan.resolved,
    operation,
    upstreamModel,
    isStream,
    plan.overrides.path_override,
    plan.overrides.query_params,
    plan.overrides.upstream_protocol,
  );
  plan.upstreamProtocols.set(key, protocol);
  return protocol;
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
  const plan = getProviderPlan(snapshot, channel, route);
  const profile = plan.overrides.modelProfile;
  if (!profile?.request_aliases?.[operation]?.length) return body;
  const upstreamProtocol = getPlannedProtocol(plan, operation, route.upstream_model, stream);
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

export function resolveRouteUpstreamProtocol(
  snapshot: Pick<ConfigSnapshot, "plugins">,
  channel: ChannelRecord,
  route: RouteRecord,
  operation: Operation,
  isStream: boolean,
): Protocol | null {
  try {
    return getPlannedProtocol(
      getProviderPlan(snapshot, channel, route),
      operation,
      route.upstream_model,
      isStream,
    );
  } catch {
    return null;
  }
}

export function adaptiveRouteProfile(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  isStream: boolean,
) {
  try {
    const plan = getProviderPlan(snapshot, channel, route);
    const { resolved, overrides, extraHeaderEntries } = plan;
    const declarative = resolved.kind === "DECLARATIVE" ? resolved.config : null;
    const endpoint = declarative?.endpoints.chat ?? declarative?.endpoints.default;
    const compatibility = new Bun.CryptoHasher("sha256")
      .update(
        canonical({
          protocol: getPlannedProtocol(plan, "chat", route.upstream_model, isStream),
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
    return { compatibility, revision };
  } catch {
    return undefined;
  }
}

export type PrepareUpstreamOptions = {
  channel: ChannelRecord;
  route: RouteRecord;
  snapshot: Pick<ConfigSnapshot, "plugins">;
  secret: string;
  operation: Operation;
  clientBody: Record<string, unknown>;
  outputBound?: number;
  multipartEntries?: readonly [string, string | File][];
  isStream: boolean;
  canMutateClientBody?: boolean;
  alreadyValidated?: boolean;
  meteredValidation?: MeteredValidationOptions;
  estimateInputTokens?: boolean;
  vertexTokens: VertexTokens;
  wasmExecutor: WasmRuntimeExecutor | null;
  signingPublicKeyPem?: string;
  tenantId?: string;
  traceparent?: string;
  onFieldDropped?: (source: Protocol, target: Protocol, field: string) => void;
  onFieldRejected?: (source: Protocol, target: Protocol, field: string) => void;
  signal: AbortSignal;
};

export function assertProviderDestination(baseUrl: string, url: URL): void {
  if (url.origin !== new URL(baseUrl).origin) {
    throw new GatewayError(
      502,
      "invalid_provider_config",
      "Upstream request escaped its configured origin",
    );
  }
}

function renderDeclarativeEndpoint(
  channel: ChannelRecord,
  route: RouteRecord,
  config: DeclarativeProviderConfig,
  overrides: MergedProviderOverrides,
  operation: Operation,
  isStream: boolean,
): URL {
  try {
    return renderEndpointUrl({
      baseUrl: channel.base_url,
      config,
      operation,
      upstreamModel: route.upstream_model,
      isStream,
      ...(overrides.path_override ? { pathOverride: overrides.path_override } : {}),
      extraQuery: overrides.query_params,
    });
  } catch (err) {
    throw new GatewayError(
      502,
      "provider_adapter_failed",
      err instanceof Error ? err.message : "Failed to render provider endpoint URL",
    );
  }
}

function renderMultipartEndpoint(
  channel: ChannelRecord,
  route: RouteRecord,
  resolved: ResolvedProvider,
  overrides: MergedProviderOverrides,
  operation: keyof typeof multipartPaths,
  isStream: boolean,
): URL {
  if (
    resolved.kind === "DECLARATIVE" &&
    (resolved.config.endpoints[operation] ||
      resolved.config.endpoints.default ||
      overrides.path_override)
  ) {
    return renderDeclarativeEndpoint(
      channel,
      route,
      resolved.config,
      overrides,
      operation,
      isStream,
    );
  }
  return joinBase(
    channel.base_url,
    selectEndpointPath(overrides.path_override, isStream) ?? multipartPaths[operation],
  );
}

export function validateRouteAdapter(
  snapshot: ConfigSnapshot,
  channel: ChannelRecord,
  route: RouteRecord,
  options: {
    secret: string;
    wasmExecutor: WasmRuntimeExecutor | null;
    signingPublicKeyPem: string | undefined;
  },
): void {
  const { resolved, overrides } = getProviderPlan(snapshot, channel, route);
  if (channel.provider_plugin_id && snapshot.revokedPlugins.has(channel.provider_plugin_id)) {
    throw new Error("Provider revision is revoked");
  }
  validateAuthCredentials(resolved.config.auth, options.secret);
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
        renderMultipartEndpoint(channel, route, resolved, overrides, operation, false),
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
      const url = renderDeclarativeEndpoint(
        channel,
        route,
        resolved.config,
        overrides,
        operation,
        isStream,
      );
      assertProviderDestination(channel.base_url, url);
    }
  }
}

function prepareJsonPayload(
  options: Omit<PrepareUpstreamOptions, "signal">,
  plan: CachedProviderPlan,
  upstreamProtocol: Protocol | null,
) {
  if (options.operation === "videos" && !supportsProviderTaskQuery(plan.resolved.config)) {
    throw new GatewayError(
      422,
      "unsupported_capability",
      "Video adapter does not query by task ID",
    );
  }
  const payloadOpts: Parameters<typeof prepareProviderPayload>[0] = {
    resolved: plan.resolved,
    merged: plan.overrides,
    operation: options.operation,
    upstreamProtocol,
    upstreamModel: options.route.upstream_model,
    clientBody: options.clientBody,
    isStream: options.isStream,
    conversionMode: plan.requestPolicy?.conversion_mode ?? "strict",
    ...(plan.requestPolicy && { aliasPolicy: plan.requestPolicy }),
  };
  if (options.canMutateClientBody) payloadOpts.canMutateClientBody = true;
  if (options.onFieldDropped) payloadOpts.onFieldDropped = options.onFieldDropped;
  let rejectedField: string | undefined;
  if (upstreamProtocol !== options.operation) {
    payloadOpts.onFieldRejected = (source, target, field) => {
      rejectedField = field;
      options.onFieldRejected?.(source, target, field);
    };
  }
  if (options.outputBound !== undefined) payloadOpts.outputBound = options.outputBound;
  try {
    return prepareProviderPayload(payloadOpts);
  } catch (error) {
    throw annotateProviderParameterError(
      error,
      options.operation,
      upstreamProtocol,
      plan.resolved.plugin_id,
      "request_prepare",
      rejectedField,
    );
  }
}

function validatePreparedPayload(
  payload: Record<string, unknown>,
  plan: CachedProviderPlan,
  upstreamProtocol: Protocol | null,
  options: Omit<PrepareUpstreamOptions, "signal">,
  preservation?: Parameters<typeof validateProviderPayload>[4],
): void {
  try {
    validateProviderPayload(
      payload,
      upstreamProtocol,
      plan.overrides.modelProfile,
      plan.requestPolicy?.upstream,
      preservation,
    );
  } catch (error) {
    throw annotateProviderParameterError(
      error,
      options.operation,
      upstreamProtocol,
      plan.resolved.plugin_id,
      "outbound_validation",
    );
  }
  if (!(
    options.alreadyValidated &&
    plan.payloadPreservesMetering &&
    (upstreamProtocol === null || upstreamProtocol === options.operation)
  )) {
    validateMeteredRequest(
      payload,
      upstreamProtocol ?? options.operation,
      options.meteredValidation,
    );
  }
}

export type UpstreamRequestPlan =
  | PreparedUpstreamRequest
  | (Pick<PreparedUpstreamRequest, "usageDialect" | "estimatedInputTokens"> & {
      authorize(signal: AbortSignal): Promise<PreparedUpstreamRequest>;
    });

export function planDeclarativeRequest(
  options: Omit<PrepareUpstreamOptions, "signal">,
): UpstreamRequestPlan | null {
  const { channel, route, snapshot, secret, operation, clientBody, multipartEntries, isStream } =
    options;
  if (multipartEntries && isMultipartOperation(operation)) return null;
  const plan = getProviderPlan(snapshot, channel, route);
  const { resolved, overrides: mergedOverrides, extraHeaderEntries, staticEndpoints } = plan;
  if (resolved.kind !== "DECLARATIVE") return null;
  const auth = resolved.config.auth;

  if (plan.requestPolicy) validateRequestPolicy(clientBody, plan.requestPolicy);

  const upstreamProtocol = getPlannedProtocol(plan, operation, route.upstream_model, isStream);
  const usageDialect = resolved.config.usage_dialect;
  const streamFraming = isStream ? plan.streamFraming : getProviderStreamFraming();

  const endpointKey = `${operation}:${isStream ? 1 : 0}`;
  let url = staticEndpoints.get(endpointKey);
  if (!url) {
    url = renderDeclarativeEndpoint(
      channel,
      route,
      resolved.config,
      mergedOverrides,
      operation,
      isStream,
    );
    assertProviderDestination(channel.base_url, url);
    staticEndpoints.set(endpointKey, url);
  }

  const { payload, droppedFields, eagerInputTools, thinkingDisplay, preservation } =
    prepareJsonPayload(options, plan, upstreamProtocol);
  validatePreparedPayload(payload, plan, upstreamProtocol, options, preservation);

  const headers: Record<string, string> = {};
  if (options.traceparent) headers.traceparent = options.traceparent;
  if (isStream) headers.accept = streamFraming.accept;
  for (let i = 0; i < extraHeaderEntries.length; i++) {
    const pair = extraHeaderEntries[i]!;
    headers[pair[0]] = pair[1];
  }
  headers["content-type"] = "application/json";
  let secretValid = true;
  if (plan.authHeaderKey && secret) {
    if (plan.lastSecret !== secret) {
      plan.lastSecret = secret;
      plan.lastSecretValid = isValidHttpHeaderValue(secret);
      plan.lastAuthValue = `${plan.authPrefix}${secret}`;
    }
    secretValid = plan.lastSecretValid;
    headers[plan.authHeaderKey] = plan.lastAuthValue;
  }

  const body = stringifyExact(payload);
  const estimatedInputTokens = options.estimateInputTokens
    ? estimateTextInputForProtocol(upstreamProtocol, usageDialect, payload, body)
    : undefined;
  const request: PreparedUpstreamRequest = {
    url,
    headers,
    headersValidated: extraHeaderEntries.length === 0 && auth.scheme !== "header" && secretValid,
    body,
    ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
    upstreamProtocol,
    usageDialect,
    streamFraming,
    resolvedProvider: resolved,
    mergedOverrides,
    droppedFields,
    ...(eagerInputTools && { eagerInputTools }),
    ...(thinkingDisplay && { thinkingDisplay }),
  };
  if (auth.scheme === "none" || auth.scheme === "bearer" || auth.scheme === "header")
    return request;
  return {
    usageDialect,
    ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
    async authorize(signal) {
      const signedUrl = new URL(request.url.href);
      const signedHeaders = new Headers(headers);
      const bytes = encoder.encode(body);
      await applyAuthToRequest({
        auth,
        secret,
        url: signedUrl,
        headers: signedHeaders,
        body: bytes,
        vertexTokens: options.vertexTokens,
        signal,
      });
      return {
        ...request,
        url: signedUrl,
        headers: signedHeaders,
        headersValidated: false,
        body: bytes,
      };
    },
  };
}

export async function prepareUpstreamRequest(
  options: PrepareUpstreamOptions,
): Promise<PreparedUpstreamRequest> {
  const {
    channel,
    route,
    snapshot,
    secret,
    operation,
    clientBody,
    multipartEntries,
    isStream,
    vertexTokens,
    wasmExecutor,
    signingPublicKeyPem,
    traceparent,
    signal,
  } = options;

  const declarative = planDeclarativeRequest(options);
  if (declarative) return "authorize" in declarative ? declarative.authorize(signal) : declarative;
  const plan = getProviderPlan(snapshot, channel, route);
  if (plan.requestPolicy) validateRequestPolicy(clientBody, plan.requestPolicy);

  const { resolved, overrides: mergedOverrides } = plan;
  const upstreamProtocol = getPlannedProtocol(plan, operation, route.upstream_model, isStream);
  const usageDialect = resolved.config.usage_dialect;
  const streamFraming = isStream ? plan.streamFraming : getProviderStreamFraming();

  const headers = new Headers();
  if (traceparent) headers.set("traceparent", traceparent);
  if (isStream) headers.set("accept", streamFraming.accept);
  for (const [k, v] of Object.entries(sanitizeProviderHeaders(mergedOverrides.extra_headers))) {
    headers.set(k, v);
  }

  if (multipartEntries && isMultipartOperation(operation)) {
    const url = renderMultipartEndpoint(
      channel,
      route,
      resolved,
      mergedOverrides,
      operation,
      isStream,
    );
    assertProviderDestination(channel.base_url, url);
    const encoded = await encodeMultipartWithModel(multipartEntries, route.upstream_model);
    headers.set("content-type", encoded.contentType);
    await applyAuthToRequest({
      auth: resolved.config.auth,
      secret,
      url,
      headers,
      body: encoded.bytes,
      vertexTokens,
      signal,
    });
    return {
      url,
      headers,
      body: encoded.bytes,
      upstreamProtocol: null,
      usageDialect,
      streamFraming,
      resolvedProvider: resolved,
      mergedOverrides,
      droppedFields: [],
    };
  }

  headers.set("content-type", "application/json");
  const { payload, droppedFields, eagerInputTools, thinkingDisplay, preservation } =
    prepareJsonPayload(options, plan, upstreamProtocol);

  if (resolved.kind !== "WASM")
    throw new GatewayError(502, "provider_adapter_failed", "Missing declarative request plan");
  let wasmOut: Awaited<ReturnType<typeof invokeWasmProviderRequest>>;
  try {
    wasmOut = await invokeWasmProviderRequest({
      executor: wasmExecutor,
      plugin: resolved.plugin,
      config: resolved.config,
      ...(options.tenantId ? { tenantId: options.tenantId } : {}),
      ...(options.signal ? { signal: options.signal } : {}),
      ...(signingPublicKeyPem ? { signingPublicKeyPem } : {}),
      input: {
        operation,
        upstream_model: route.upstream_model,
        stream: isStream,
        client_protocol: isConversationalOperation(operation) ? operation : null,
        body: payload,
        headers: sanitizeProviderHeaders(mergedOverrides.extra_headers),
      },
    });
  } catch (err) {
    if (err instanceof WasmCapacityError) {
      throw new GatewayError(503, "provider_capacity_unavailable", err.message);
    }
    if (err instanceof WasmPluginFaultError) {
      throw new GatewayError(502, "provider_plugin_fault", err.message);
    }
    if (err instanceof GatewayError) throw err;
    throw new GatewayError(
      502,
      "provider_adapter_failed",
      err instanceof Error ? err.message : "WASM provider adapt_request failed",
    );
  }
  const url = joinBase(
    channel.base_url,
    selectEndpointPath(mergedOverrides.path_override, isStream) ?? wasmOut.path,
  );
  for (const [k, v] of Object.entries(wasmOut.query ?? {})) {
    url.searchParams.set(k, v);
  }
  for (const [k, v] of Object.entries(mergedOverrides.query_params)) {
    url.searchParams.set(k, v);
  }
  for (const [k, v] of Object.entries(wasmOut.headers ?? {})) {
    headers.set(k, v);
  }
  const finalBody = prepareWasmProviderPayload(
    resolved,
    mergedOverrides,
    wasmOut.body,
    operation,
    upstreamProtocol,
    options.outputBound,
  );
  if (upstreamProtocol !== null || resolved.config.base_dialect !== "passthrough") {
    validatePreparedPayload(finalBody, plan, upstreamProtocol, options, preservation);
  }
  const bodyBytes = encoder.encode(stringifyExact(finalBody));

  assertProviderDestination(channel.base_url, url);
  await applyAuthToRequest({
    auth: resolved.config.auth,
    secret,
    url,
    headers,
    body: bodyBytes,
    vertexTokens,
    signal,
  });

  return {
    url,
    headers,
    body: bodyBytes,
    upstreamProtocol,
    usageDialect,
    streamFraming,
    resolvedProvider: resolved,
    mergedOverrides,
    droppedFields,
    ...(eagerInputTools && { eagerInputTools }),
    ...(thinkingDisplay && { thinkingDisplay }),
  };
}

const RETRY_AFTER_HTTP_DATE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s\d{2}\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s\d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2}\s\d{2}:\d{2}:\d{2}\sGMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s(?:\d{2}|\s\d)\s\d{2}:\d{2}:\d{2}\s\d{4})$/i;

export function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1000;
    return Number.isFinite(milliseconds) ? Math.round(milliseconds) : undefined;
  }
  if (!RETRY_AFTER_HTTP_DATE.test(trimmed)) return undefined;
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.max(0, ts - Date.now());
  }
  return undefined;
}
