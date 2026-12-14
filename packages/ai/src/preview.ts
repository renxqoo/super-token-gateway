import { isConversationalOperation } from "./values/vocabulary.ts";
import type {
  RequestPolicy,
  AuthSchemeConfig,
  ProviderAdapterOverrides,
} from "./provider/config.ts";
import type { Operation, Usage } from "./values/vocabulary.ts";
import { type MatchedProviderError, providerErrorStatus } from "./provider/declarative.ts";
import type { ResolvedProvider, WasmProviderHooks } from "./provider/resolved.ts";
import {
  createProviderUnaryBody,
  inspectProviderUnaryResponse,
} from "./provider/unary-response.ts";
import { copyExact, trackExactChild } from "./protocol/json.ts";
import { compileProviderBinding } from "./binding.ts";
import {
  inspectMeteredRequestSignals,
  resolveOutputReservationBounds,
  validateMeteredRequest,
} from "./metering.ts";
import { prepareUpstreamRequest } from "./plan.ts";
import type { HeaderAuthScheme, RequestSigner } from "./signer.ts";

function redactedHeader(auth: HeaderAuthScheme) {
  return auth.scheme === "bearer"
    ? { name: "authorization", value: "Bearer <REDACTED>", valid: true }
    : {
        name: auth.header_name.toLowerCase(),
        value: `${auth.prefix ?? ""}<REDACTED>`,
        valid: true,
      };
}

function applyRedactedAuthPreview(auth: AuthSchemeConfig, url: URL, headers: Headers): void {
  switch (auth.scheme) {
    case "none":
      return;
    case "bearer":
    case "header": {
      const { name, value } = redactedHeader(auth);
      headers.set(name, value);
      return;
    }
    case "gcp_vertex_oauth":
      headers.set("authorization", "Bearer <REDACTED>");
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

const previewSigner: RequestSigner = {
  staticHeader: redactedHeader,
  async sign(auth, { url, headers }) {
    applyRedactedAuthPreview(auth, url, headers);
  },
};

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
  resolved: ResolvedProvider;
  wasmHooks?: WasmProviderHooks;
  baseUrl: string;
  operation: Operation;
  upstreamModel: string;
  stream: boolean;
  clientBody: Record<string, unknown>;
  channelAdapterConfig?: ProviderAdapterOverrides;
  routeAdapterOverrides?: ProviderAdapterOverrides;
  outputBound?: number;
  requestPolicy?: RequestPolicy;
  unboundProviderRelease?: boolean;
  signal?: AbortSignal;
  mockUpstreamResponse?: {
    status: number;
    headers?: Record<string, string> | undefined;
    body: Record<string, unknown>;
  };
}): Promise<ProviderRequestPreview> {
  const { resolved, wasmHooks } = options;
  const binding = compileProviderBinding(resolved, {
    baseUrl: options.baseUrl,
    upstreamModel: options.upstreamModel,
    channelAdapterConfig: options.channelAdapterConfig,
    routeAdapterOverrides: options.routeAdapterOverrides,
    requestPolicy: options.requestPolicy,
  });
  const operation = options.operation;
  const clientBody: Record<string, unknown> =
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
  const signals = inspectMeteredRequestSignals(clientBody, operation);
  let finalBody: Record<string, unknown> | undefined;
  const request = await prepareUpstreamRequest({
    binding,
    signer: previewSigner,
    operation,
    clientBody,
    isStream: options.stream,
    ...(outputBound !== undefined ? { outputBound } : {}),
    ...(wasmHooks && { wasmHooks }),
    ...(options.unboundProviderRelease && { unboundProviderRelease: true }),
    onPreparedJson: (body) => {
      finalBody = body;
    },
    meteredValidation: {
      ...(signals.serviceTier ? { requiredServiceTier: signals.serviceTier } : {}),
      allowedHostedTools: signals.hostedTools,
    },
    signal: options.signal ?? new AbortController().signal,
  });
  const { upstreamProtocol } = request;
  if (!finalBody) throw new Error("Provider preview requires a prepared JSON body");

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
        aliases: request.parameterAliases ?? [],
        dropped_fields: request.droppedFields,
      },
    }),
    prepared_request: {
      url: request.url.toString(),
      headers: Object.fromEntries(new Headers(request.headers)),
      body: finalBody,
    },
  };
  trackExactChild(result, finalBody);

  if (options.mockUpstreamResponse) {
    const mock = options.mockUpstreamResponse;
    const { error, wasm } = await inspectProviderUnaryResponse(
      request,
      operation,
      options.upstreamModel,
      mock,
      () => (options.signal ? { signal: options.signal } : {}),
    );
    if (error) {
      result.decoded_response = {
        status: providerErrorStatus(error.retry_kind),
        retry_kind: error.retry_kind,
        ...(error.message ? { error_message: error.message } : {}),
        ...(error.retry_after_ms !== undefined ? { retry_after_ms: error.retry_after_ms } : {}),
        extracted_usage: null,
      };
    } else {
      const unary = createProviderUnaryBody(request, mock.body, clientBody, wasm);
      const usage = unary.readUsage();
      const clientModel =
        typeof clientBody.model === "string" ? clientBody.model : options.upstreamModel;
      const body =
        mock.status >= 200 && mock.status < 300
          ? unary.render(operation, clientModel, usage).body
          : unary.adaptedBody;
      result.decoded_response = {
        status: wasm?.status ?? mock.status,
        retry_kind: null,
        ...(wasm?.error_message ? { error_message: wasm.error_message } : {}),
        ...(wasm?.retry_after_ms !== undefined ? { retry_after_ms: wasm.retry_after_ms } : {}),
        body,
        extracted_usage: usage ?? null,
      };
    }
  }

  if (result.decoded_response?.body) trackExactChild(result, result.decoded_response.body);
  return result;
}
