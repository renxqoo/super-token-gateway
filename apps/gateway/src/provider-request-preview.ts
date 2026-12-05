import { GatewayError, type RequestPolicy } from "@gateway/contracts";
import type { Operation, Usage } from "@gateway/kernel";
import type { AdapterOverrides, AuthSchemeConfig, ConfigSnapshot } from "@gateway/ledger";
import {
  applyResponseTransforms,
  evaluateErrorRules,
  getProviderStreamFraming,
  invokeWasmProviderRequest,
  invokeWasmProviderResponse,
  renderEndpointUrl,
  resolveProviderPlugin,
  sanitizeProviderHeaders,
  selectEndpointPath,
  type MatchedProviderError,
  type ResolvedProvider,
  type WasmRuntimeExecutor,
  isConversationalOperation,
  mergeOverridesForResolved,
  mergeUsageWithAliases,
  prepareProviderPayload,
  prepareWasmProviderPayload,
  upstreamProtocolFor,
  validateProviderPayload,
} from "@gateway/plugin-engine";
import {
  copyExact,
  decodeResponse,
  encodeResponse,
  extractFinalUsage,
  trackExactChild,
  validateRequestPolicy,
  validateUsageObject,
} from "@gateway/protocol";
import { joinBase } from "./upstream-payload.ts";
import { assertProviderDestination } from "./upstream.ts";
import {
  inspectMeteredRequestSignals,
  resolveOutputReservationBounds,
  validateMeteredRequest,
} from "./request-metering.ts";

function applyRedactedAuthPreview(auth: AuthSchemeConfig, url: URL, headers: Headers): void {
  switch (auth.scheme) {
    case "none":
      return;
    case "bearer":
    case "gcp_vertex_oauth":
      headers.set("authorization", "Bearer <REDACTED>");
      return;
    case "header":
      headers.set(auth.header_name, `${auth.prefix ?? ""}<REDACTED>`);
      return;
    case "query":
      url.searchParams.set(auth.param_name, "<REDACTED>");
      return;
    case "azure_key":
      if (auth.default_api_version !== undefined && !url.searchParams.has("api-version")) {
        url.searchParams.set("api-version", auth.default_api_version);
      }
      headers.set("api-key", "<REDACTED>");
      return;
    case "aws_sigv4":
      headers.set("authorization", "AWS4-HMAC-SHA256 <REDACTED>");
      return;
    case "hmac_sha256":
      headers.set(auth.timestamp_header, "<TIMESTAMP>");
      headers.set(auth.signature_header, `${auth.signature_prefix ?? ""}<REDACTED>`);
      if (auth.key_id_header) headers.set(auth.key_id_header, "<REDACTED>");
      return;
  }
}

type ProviderRequestPreview = {
  resolved_provider: {
    name: string;
    version: string;
    source: ResolvedProvider["source"];
    kind: ResolvedProvider["kind"];
    plugin_id: string | null;
  };
  parameter_compatibility?: {
    client_protocol: Operation;
    upstream_protocol: Operation;
    aliases: { source: string; target: string }[];
    dropped_fields: string[];
  };
  prepared_request: {
    url: string;
    headers: Record<string, string>;
    body: Record<string, unknown>;
  };
  decoded_response?: {
    status: number;
    retry_kind: MatchedProviderError["retry_kind"] | null;
    error_message?: string;
    retry_after_ms?: number;
    body?: Record<string, unknown>;
    extracted_usage: Usage | null;
  };
};

export async function previewProviderRequest(options: {
  provider: string;
  providerPluginId?: string | null;
  baseUrl: string;
  operation: Operation;
  upstreamModel: string;
  stream: boolean;
  clientBody: Record<string, unknown>;
  channelAdapterConfig?: AdapterOverrides;
  routeAdapterOverrides?: AdapterOverrides;
  outputBound?: number;
  requestPolicy?: RequestPolicy;
  mockUpstreamResponse?: {
    status: number;
    headers?: Record<string, string> | undefined;
    body: Record<string, unknown>;
  };
  snapshot: Pick<ConfigSnapshot, "plugins">;
  wasmExecutor: WasmRuntimeExecutor | null;
  signingPublicKeyPem?: string;
}): Promise<ProviderRequestPreview> {
  const resolved = resolveProviderPlugin(
    options.provider,
    options.providerPluginId,
    options.snapshot,
  );
  if (!resolved) {
    throw new GatewayError(
      404,
      "unknown_provider",
      `Provider plugin not found: ${options.provider}`,
    );
  }
  const merged = mergeOverridesForResolved(
    resolved,
    options.upstreamModel,
    options.channelAdapterConfig,
    options.routeAdapterOverrides,
  );
  const upstreamProtocol = upstreamProtocolFor(
    resolved,
    options.operation,
    options.upstreamModel,
    options.stream,
    merged.path_override,
    merged.query_params,
    merged.upstream_protocol,
  );
  const operation = options.operation;
  const clientBody =
    isConversationalOperation(operation) &&
    operation !== "gemini" &&
    (options.stream || Object.hasOwn(options.clientBody, "stream"))
      ? copyExact(options.clientBody, { ...options.clientBody, stream: options.stream })
      : options.clientBody;
  validateMeteredRequest(clientBody, operation, {
    allowPricedServiceTier: true,
    allowPricedHostedTools: true,
  });
  const { outputBound: bound } = resolveOutputReservationBounds(
    clientBody,
    operation,
    options.outputBound ?? Infinity,
  );
  const outputBound = options.outputBound === undefined ? undefined : bound;
  if (options.requestPolicy) validateRequestPolicy(clientBody, options.requestPolicy);

  const headers = new Headers();
  headers.set("content-type", "application/json");
  if (options.stream) {
    headers.set("accept", getProviderStreamFraming(resolved.config.stream_framing).accept);
  }
  for (const [k, v] of Object.entries(sanitizeProviderHeaders(merged.extra_headers))) {
    headers.set(k, v);
  }

  const { payload, thinkingDisplay, aliases, droppedFields, preservation } = prepareProviderPayload(
    {
      resolved,
      merged,
      operation: options.operation,
      upstreamProtocol,
      upstreamModel: options.upstreamModel,
      clientBody,
      isStream: options.stream,
      conversionMode: options.requestPolicy?.conversion_mode ?? "strict",
      ...(options.requestPolicy && { aliasPolicy: options.requestPolicy }),
      ...(outputBound !== undefined ? { outputBound } : {}),
    },
  );

  let url: URL;
  let finalBody: Record<string, unknown>;
  if (resolved.kind === "DECLARATIVE") {
    url = renderEndpointUrl({
      baseUrl: options.baseUrl,
      config: resolved.config,
      operation: options.operation,
      upstreamModel: options.upstreamModel,
      isStream: options.stream,
      ...(merged.path_override ? { pathOverride: merged.path_override } : {}),
      extraQuery: merged.query_params,
    });
    finalBody = payload;
  } else {
    const wasmOut = await invokeWasmProviderRequest({
      executor: options.wasmExecutor,
      plugin: resolved.plugin,
      config: resolved.config,
      ...(options.signingPublicKeyPem ? { signingPublicKeyPem: options.signingPublicKeyPem } : {}),
      input: {
        operation: options.operation,
        upstream_model: options.upstreamModel,
        stream: options.stream,
        client_protocol: isConversationalOperation(options.operation) ? options.operation : null,
        body: payload,
        headers: sanitizeProviderHeaders(merged.extra_headers),
      },
    });
    url = joinBase(
      options.baseUrl,
      selectEndpointPath(merged.path_override, options.stream) ?? wasmOut.path,
    );
    for (const [k, v] of Object.entries(wasmOut.query ?? {})) {
      url.searchParams.set(k, v);
    }
    for (const [k, v] of Object.entries(merged.query_params)) {
      url.searchParams.set(k, v);
    }
    for (const [k, v] of Object.entries(wasmOut.headers ?? {})) {
      headers.set(k, v);
    }
    finalBody = prepareWasmProviderPayload(
      resolved,
      merged,
      wasmOut.body,
      options.operation,
      upstreamProtocol,
      outputBound,
    );
  }

  assertProviderDestination(options.baseUrl, url);
  validateProviderPayload(
    finalBody,
    upstreamProtocol,
    merged.modelProfile,
    options.requestPolicy?.upstream,
    preservation,
  );
  if (
    resolved.kind !== "WASM" ||
    upstreamProtocol !== null ||
    resolved.config.base_dialect !== "passthrough"
  ) {
    const signals = inspectMeteredRequestSignals(clientBody, operation);
    validateMeteredRequest(finalBody, upstreamProtocol ?? options.operation, {
      ...(signals.serviceTier ? { requiredServiceTier: signals.serviceTier } : {}),
      allowedHostedTools: signals.hostedTools,
    });
  }
  applyRedactedAuthPreview(resolved.config.auth, url, headers);
  const plainHeaders: Record<string, string> = {};
  headers.forEach((v, k) => {
    plainHeaders[k] = v;
  });

  const result: ProviderRequestPreview = {
    resolved_provider: {
      name: resolved.name,
      version: resolved.version,
      source: resolved.source,
      kind: resolved.kind,
      plugin_id: resolved.plugin_id,
    },
    ...(upstreamProtocol && {
      parameter_compatibility: {
        client_protocol: operation,
        upstream_protocol: upstreamProtocol,
        aliases: aliases ?? [],
        dropped_fields: droppedFields,
      },
    }),
    prepared_request: {
      url: url.toString(),
      headers: plainHeaders,
      body: finalBody,
    },
  };
  trackExactChild(result, finalBody);

  if (options.mockUpstreamResponse) {
    const mockResp = options.mockUpstreamResponse;
    if (resolved.kind === "WASM" && resolved.config.hooks.includes("adapt_response")) {
      const wasmResp = await invokeWasmProviderResponse({
        executor: options.wasmExecutor,
        plugin: resolved.plugin,
        config: resolved.config,
        ...(options.signingPublicKeyPem
          ? { signingPublicKeyPem: options.signingPublicKeyPem }
          : {}),
        input: {
          operation: options.operation,
          upstream_model: options.upstreamModel,
          client_protocol: isConversationalOperation(options.operation) ? options.operation : null,
          status: mockResp.status,
          headers: mockResp.headers ?? {},
          body: mockResp.body,
        },
      });
      if (wasmResp.retry_kind) {
        result.decoded_response = {
          status: wasmResp.status ?? mockResp.status,
          retry_kind: wasmResp.retry_kind,
          ...(wasmResp.error_message ? { error_message: wasmResp.error_message } : {}),
          ...(wasmResp.retry_after_ms !== undefined
            ? { retry_after_ms: wasmResp.retry_after_ms }
            : {}),
          extracted_usage: null,
        };
      } else {
        const extractedUsage = wasmResp.usage
          ? validateUsageObject(wasmResp.usage)
          : resolved.config.usage_dialect !== "custom"
            ? (extractFinalUsage(
                mockResp.body,
                resolved.config.usage_dialect,
                merged.usage_cache_partition,
              ) ?? null)
            : null;
        let responseBody = wasmResp.body ?? mockResp.body;
        if (
          wasmResp.body === undefined &&
          isConversationalOperation(options.operation) &&
          upstreamProtocol &&
          upstreamProtocol !== options.operation
        ) {
          const completion = decodeResponse(
            mockResp.body,
            upstreamProtocol,
            resolved.config.usage_dialect,
            extractedUsage,
            merged.chatReasoningPath,
            thinkingDisplay,
          );
          responseBody = encodeResponse(completion, options.operation, options.upstreamModel);
        }
        result.decoded_response = {
          status: wasmResp.status ?? mockResp.status,
          retry_kind: null,
          ...(wasmResp.error_message ? { error_message: wasmResp.error_message } : {}),
          ...(wasmResp.retry_after_ms !== undefined
            ? { retry_after_ms: wasmResp.retry_after_ms }
            : {}),
          body: responseBody,
          extracted_usage: extractedUsage,
        };
      }
    } else {
      const matched = evaluateErrorRules(mockResp.status, mockResp.body, merged.error_rules);
      if (matched) {
        result.decoded_response = {
          status: matched.http_status ?? mockResp.status,
          retry_kind: matched.retry_kind,
          ...(matched.message ? { error_message: matched.message } : {}),
          ...(matched.retry_after_ms !== undefined
            ? { retry_after_ms: matched.retry_after_ms }
            : {}),
          extracted_usage: null,
        };
      } else {
        const transformed = applyResponseTransforms(mockResp.body, merged.response_transforms);
        const baseUsage =
          resolved.config.usage_dialect === "custom"
            ? undefined
            : extractFinalUsage(
                transformed,
                resolved.config.usage_dialect,
                merged.usage_cache_partition,
              );
        const usage = mergeUsageWithAliases(baseUsage, transformed, merged.usage_aliases) ?? null;
        let clientBodyOut = transformed;
        if (
          isConversationalOperation(options.operation) &&
          upstreamProtocol &&
          upstreamProtocol !== options.operation
        ) {
          const completion = decodeResponse(
            transformed,
            upstreamProtocol,
            resolved.config.usage_dialect,
            usage,
            merged.chatReasoningPath,
            thinkingDisplay,
          );
          clientBodyOut = encodeResponse(
            completion,
            options.operation,
            typeof options.clientBody.model === "string"
              ? options.clientBody.model
              : options.upstreamModel,
          );
        }
        result.decoded_response = {
          status: mockResp.status,
          retry_kind: null,
          body: clientBodyOut,
          extracted_usage: usage,
        };
      }
    }
  }

  if (result.decoded_response?.body) trackExactChild(result, result.decoded_response.body);
  return result;
}
