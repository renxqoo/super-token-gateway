import { joinBase } from "./provider/endpoint-url.ts";
import { isConversationalOperation } from "./values/vocabulary.ts";
import { ModelError } from "./values/errors.ts";
import type { Operation, Protocol } from "./values/vocabulary.ts";
import { supportsProviderTaskQuery } from "./provider/config.ts";
import { getProviderStreamFraming } from "./provider/stream-framing.ts";
import {
  prepareProviderPayload,
  prepareWasmProviderPayload,
  validateProviderPayload,
} from "./provider/request.ts";
import { sanitizeProviderHeaders } from "./provider/guards.ts";
import { selectEndpointPath } from "./provider/declarative.ts";
import {
  ProviderCapacityError,
  ProviderPluginFaultError,
  requireWasmHooks,
  type ResolvedProvider,
  type WasmCallContext,
  type WasmProvider,
  type WasmProviderHooks,
  type WasmProviderRequestOutput,
} from "./provider/resolved.ts";
import { stringifyExact } from "./protocol/json.ts";
import { validateRequestPolicy } from "./protocol/policy.ts";
import {
  assertProviderDestination,
  plannedProtocol,
  renderDeclarativeEndpoint,
  renderMultipartEndpoint,
  type ProviderBinding,
} from "./binding.ts";
import { estimateTextInputForProtocol } from "./input-estimate.ts";
import {
  observedOutputLimit,
  validateMeteredRequest,
  type MeteredValidationOptions,
} from "./metering.ts";
import { annotateProviderParameterError } from "./parameter-diagnostics.ts";
import {
  encodeMultipartWithModel,
  isMultipartOperation,
  type PreparedUpstreamRequest,
} from "./payload.ts";
import type { RequestSigner } from "./signer.ts";

const encoder = new TextEncoder();

export type PrepareUpstreamOptions = {
  binding: ProviderBinding;
  signer: RequestSigner;
  operation: Operation;
  clientBody: Record<string, unknown>;
  outputBound?: number;
  multipartEntries?: readonly [string, string | File][];
  isStream: boolean;
  canMutateClientBody?: boolean;
  alreadyValidated?: boolean;
  meteredValidation?: MeteredValidationOptions;
  estimateInputTokens?: boolean;
  wasmHooks?: WasmProviderHooks;
  tenantId?: string;
  traceparent?: string;
  unboundProviderRelease?: boolean;
  onPreparedJson?: (body: Record<string, unknown>) => void;
  onFieldDropped?: (source: Protocol, target: Protocol, field: string) => void;
  onFieldRejected?: (source: Protocol, target: Protocol, field: string) => void;
  signal: AbortSignal;
};

type ProviderPayloadInput = Pick<
  PrepareUpstreamOptions,
  | "operation"
  | "clientBody"
  | "isStream"
  | "outputBound"
  | "canMutateClientBody"
  | "onFieldDropped"
  | "onFieldRejected"
>;

function draftProviderPayload(
  binding: ProviderBinding<ResolvedProvider>,
  input: ProviderPayloadInput,
  upstreamProtocol: Protocol | null,
) {
  const payloadOpts: Parameters<typeof prepareProviderPayload>[0] = {
    resolved: binding.resolved,
    merged: binding.overrides,
    operation: input.operation,
    upstreamProtocol,
    upstreamModel: binding.upstreamModel,
    clientBody: input.clientBody,
    isStream: input.isStream,
    conversionMode: binding.requestPolicy?.conversion_mode ?? "strict",
    ...(binding.requestPolicy && { aliasPolicy: binding.requestPolicy }),
  };
  if (input.canMutateClientBody) payloadOpts.canMutateClientBody = true;
  if (input.onFieldDropped) payloadOpts.onFieldDropped = input.onFieldDropped;
  let rejectedField: string | undefined;
  if (upstreamProtocol !== input.operation) {
    payloadOpts.onFieldRejected = (source, target, field) => {
      rejectedField = field;
      input.onFieldRejected?.(source, target, field);
    };
  }
  if (input.outputBound !== undefined) payloadOpts.outputBound = input.outputBound;
  try {
    return prepareProviderPayload(payloadOpts);
  } catch (error) {
    throw annotateProviderParameterError(
      error,
      input.operation,
      upstreamProtocol,
      binding.resolved.plugin_id ?? `builtin:${binding.resolved.name}`,
      "request_prepare",
      rejectedField,
    );
  }
}

function validateProviderDraft(
  payload: Record<string, unknown>,
  binding: ProviderBinding<ResolvedProvider>,
  upstreamProtocol: Protocol | null,
  operation: Operation,
  skipMetering: boolean,
  meteredValidation: MeteredValidationOptions | undefined,
  preservation?: Parameters<typeof validateProviderPayload>[4],
): void {
  try {
    validateProviderPayload(
      payload,
      upstreamProtocol,
      binding.overrides.modelProfile,
      binding.requestPolicy?.upstream,
      preservation,
    );
  } catch (error) {
    throw annotateProviderParameterError(
      error,
      operation,
      upstreamProtocol,
      binding.resolved.plugin_id ?? `builtin:${binding.resolved.name}`,
      "outbound_validation",
    );
  }
  if (!skipMetering) {
    validateMeteredRequest(payload, upstreamProtocol ?? operation, meteredValidation);
  }
}

async function invokeWasmRequest(
  binding: ProviderBinding<WasmProvider>,
  operation: Operation,
  isStream: boolean,
  payload: Record<string, unknown>,
  hooks: WasmProviderHooks | undefined,
  context: WasmCallContext,
): Promise<WasmProviderRequestOutput> {
  return requireWasmHooks(hooks).adaptRequest(
    {
      operation,
      upstream_model: binding.upstreamModel,
      stream: isStream,
      client_protocol: isConversationalOperation(operation) ? operation : null,
      body: payload,
      headers: sanitizeProviderHeaders(binding.overrides.extra_headers),
    },
    context,
  );
}

function applyWasmRequest(
  binding: ProviderBinding<WasmProvider>,
  adapted: WasmProviderRequestOutput,
  headers: Headers,
  operation: Operation,
  isStream: boolean,
  upstreamProtocol: Protocol | null,
  outputBound: number | undefined,
): { url: URL; body: Record<string, unknown> } {
  const { overrides } = binding;
  const url = joinBase(
    binding.baseUrl,
    selectEndpointPath(overrides.path_override, isStream) ?? adapted.path,
  );
  for (const [k, v] of Object.entries(adapted.query ?? {})) {
    url.searchParams.set(k, v);
  }
  for (const [k, v] of Object.entries(overrides.query_params)) {
    url.searchParams.set(k, v);
  }
  for (const [k, v] of Object.entries(adapted.headers ?? {})) {
    headers.set(k, v);
  }
  return {
    url,
    body: prepareWasmProviderPayload(
      binding.resolved,
      overrides,
      adapted.body,
      operation,
      upstreamProtocol,
      outputBound,
    ),
  };
}

function prepareJsonPayload(
  options: Omit<PrepareUpstreamOptions, "signal">,
  plan: ProviderBinding,
  upstreamProtocol: Protocol | null,
) {
  if (
    options.operation === "videos" &&
    !options.unboundProviderRelease &&
    !supportsProviderTaskQuery(plan.resolved.config)
  ) {
    throw new ModelError(422, "unsupported_capability", "Video adapter does not query by task ID");
  }
  return draftProviderPayload(plan, options, upstreamProtocol);
}

function validatePreparedPayload(
  payload: Record<string, unknown>,
  plan: ProviderBinding,
  upstreamProtocol: Protocol | null,
  options: Omit<PrepareUpstreamOptions, "signal">,
  preservation?: Parameters<typeof validateProviderPayload>[4],
): void {
  validateProviderDraft(
    payload,
    plan,
    upstreamProtocol,
    options.operation,
    Boolean(
      options.alreadyValidated &&
      plan.payloadPreservesMetering &&
      (upstreamProtocol === null || upstreamProtocol === options.operation),
    ),
    options.meteredValidation,
    preservation,
  );
}

export type UpstreamRequestPlan =
  | PreparedUpstreamRequest
  | (Pick<PreparedUpstreamRequest, "usageDialect" | "estimatedInputTokens"> & {
      authorize(signal: AbortSignal): Promise<PreparedUpstreamRequest>;
    });

export function planDeclarativeRequest(
  options: Omit<PrepareUpstreamOptions, "signal">,
): UpstreamRequestPlan | null {
  const { binding: plan, signer, operation, clientBody, multipartEntries, isStream } = options;
  if (multipartEntries && isMultipartOperation(operation)) return null;
  const { resolved, overrides: mergedOverrides, extraHeaderEntries, staticEndpoints } = plan;
  if (resolved.kind !== "DECLARATIVE") return null;
  const auth = resolved.config.auth;

  if (plan.requestPolicy) validateRequestPolicy(clientBody, plan.requestPolicy);

  const upstreamProtocol = plannedProtocol(plan, operation, isStream);
  const usageDialect = resolved.config.usage_dialect;
  const streamFraming = isStream ? plan.streamFraming : getProviderStreamFraming();

  const endpointKey = `${operation}:${isStream ? 1 : 0}`;
  let url = staticEndpoints.get(endpointKey);
  if (!url) {
    url = renderDeclarativeEndpoint(plan, resolved.config, operation, isStream);
    assertProviderDestination(plan.baseUrl, url);
    staticEndpoints.set(endpointKey, url);
  }

  const { payload, droppedFields, aliases, eagerInputTools, thinkingDisplay, preservation } =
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
  if (auth.scheme === "bearer" || auth.scheme === "header") {
    const authHeader = signer.staticHeader(auth);
    if (authHeader) {
      secretValid = authHeader.valid;
      headers[authHeader.name] = authHeader.value;
    }
  }

  const body = stringifyExact(payload);
  options.onPreparedJson?.(payload);
  const estimatedInputTokens = options.estimateInputTokens
    ? estimateTextInputForProtocol(upstreamProtocol, usageDialect, payload, body)
    : undefined;
  const request: PreparedUpstreamRequest = {
    url,
    headers,
    headersValidated: extraHeaderEntries.length === 0 && auth.scheme !== "header" && secretValid,
    body,
    outputLimit: observedOutputLimit(payload, upstreamProtocol ?? options.operation),
    ...(estimatedInputTokens !== undefined ? { estimatedInputTokens } : {}),
    upstreamProtocol,
    usageDialect,
    streamFraming,
    resolvedProvider: resolved,
    mergedOverrides,
    droppedFields,
    ...(aliases && { parameterAliases: aliases }),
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
      await signer.sign(auth, { url: signedUrl, headers: signedHeaders, body: bytes }, signal);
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
    binding: plan,
    signer,
    operation,
    clientBody,
    multipartEntries,
    isStream,
    wasmHooks,
    traceparent,
    signal,
  } = options;

  const declarative = planDeclarativeRequest(options);
  if (declarative) return "authorize" in declarative ? declarative.authorize(signal) : declarative;
  if (plan.requestPolicy) validateRequestPolicy(clientBody, plan.requestPolicy);

  const { resolved, overrides: mergedOverrides } = plan;
  const upstreamProtocol = plannedProtocol(plan, operation, isStream);
  const usageDialect = resolved.config.usage_dialect;
  const streamFraming = isStream ? plan.streamFraming : getProviderStreamFraming();

  const headers = new Headers();
  if (traceparent) headers.set("traceparent", traceparent);
  if (isStream) headers.set("accept", streamFraming.accept);
  for (const [k, v] of Object.entries(sanitizeProviderHeaders(mergedOverrides.extra_headers))) {
    headers.set(k, v);
  }

  if (multipartEntries && isMultipartOperation(operation)) {
    const url = renderMultipartEndpoint(plan, operation, isStream);
    assertProviderDestination(plan.baseUrl, url);
    const encoded = await encodeMultipartWithModel(multipartEntries, plan.upstreamModel);
    headers.set("content-type", encoded.contentType);
    await signer.sign(resolved.config.auth, { url, headers, body: encoded.bytes }, signal);
    return {
      url,
      headers,
      body: encoded.bytes,
      upstreamProtocol: null,
      usageDialect,
      streamFraming,
      resolvedProvider: resolved,
      ...(wasmHooks && { wasmHooks }),
      mergedOverrides,
      droppedFields: [],
    };
  }

  headers.set("content-type", "application/json");
  const { payload, droppedFields, aliases, eagerInputTools, thinkingDisplay, preservation } =
    prepareJsonPayload(options, plan, upstreamProtocol);

  if (resolved.kind !== "WASM")
    throw new ModelError(502, "provider_adapter_failed", "Missing declarative request plan");
  const wasmPlan = plan as ProviderBinding<WasmProvider>;
  let wasmOut: WasmProviderRequestOutput;
  try {
    wasmOut = await invokeWasmRequest(wasmPlan, operation, isStream, payload, wasmHooks, {
      ...(options.tenantId ? { tenantId: options.tenantId } : {}),
      signal,
    });
  } catch (err) {
    if (err instanceof ProviderCapacityError) {
      throw new ModelError(503, "provider_capacity_unavailable", err.message);
    }
    if (err instanceof ProviderPluginFaultError) {
      throw new ModelError(502, "provider_plugin_fault", err.message);
    }
    if (err instanceof ModelError) throw err;
    throw new ModelError(
      502,
      "provider_adapter_failed",
      err instanceof Error ? err.message : "WASM provider adapt_request failed",
    );
  }
  const { url, body: finalBody } = applyWasmRequest(
    wasmPlan,
    wasmOut,
    headers,
    operation,
    isStream,
    upstreamProtocol,
    options.outputBound,
  );
  if (upstreamProtocol !== null || resolved.config.base_dialect !== "passthrough") {
    validatePreparedPayload(finalBody, plan, upstreamProtocol, options, preservation);
  }
  const bodyBytes = encoder.encode(stringifyExact(finalBody));

  assertProviderDestination(plan.baseUrl, url);
  await signer.sign(resolved.config.auth, { url, headers, body: bodyBytes }, signal);
  options.onPreparedJson?.(finalBody);

  return {
    url,
    headers,
    body: bodyBytes,
    outputLimit: observedOutputLimit(finalBody, upstreamProtocol ?? operation),
    upstreamProtocol,
    usageDialect,
    streamFraming,
    resolvedProvider: resolved,
    ...(wasmHooks && { wasmHooks }),
    mergedOverrides,
    droppedFields,
    ...(aliases && { parameterAliases: aliases }),
    ...(eagerInputTools && { eagerInputTools }),
    ...(thinkingDisplay && { thinkingDisplay }),
  };
}
