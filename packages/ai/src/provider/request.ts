import { ModelError, optionalObject } from "../values/errors.ts";
import type { RequestPolicy, ProviderModelProfile, ProviderAdapterOverrides } from "./config.ts";
import { clearExactProperty, copyExact } from "../protocol/json.ts";
import { readGeminiGenerationConfig } from "../protocol/request-gemini.ts";
import { decodeRequest } from "../protocol/request.ts";
import { encodeRequest } from "../protocol/request-encode.ts";
import type { ResponsesToolBindings } from "../protocol/responses-tools.ts";
import { validateRequestPolicy } from "../protocol/policy.ts";
import type {
  ConversionMode,
  EncodeRequestOptions,
  ThinkingDisplay,
} from "../protocol/request-policy.ts";
import {
  isConversationalOperation,
  protocols,
  type Operation,
  type Protocol,
} from "../values/vocabulary.ts";
import {
  applyBodyTransforms,
  getAtPath,
  renderEndpointUrl,
  resolveEndpointPath,
} from "./declarative.ts";
import { applyProviderRequestRules } from "./request-rules.ts";
import type { MergedProviderOverrides } from "./request-config.ts";
import type { ResolvedProvider } from "./resolved.ts";
import { applyRequestParameterAliases, captureAliasedParameters } from "./request-aliases.ts";
import { prepareProviderBinaryRequest } from "./binary-response.ts";
import {
  backfillMissingReasoningOnToolTurns,
  resolveMessagesCompatibility,
  stripCustomToolType,
} from "./compatibility.ts";
import {
  isUnset,
  rejectGeminiField,
  supportsExplicitThinkingOff,
  type ParameterPreservation,
} from "./request-validation.ts";

export function providerProbeSample(protocol: Protocol, model: string, stream = false) {
  const outputBound = 16;
  const clientBody = encodeRequest(
    {
      messages: [{ role: "user", parts: [{ type: "text", text: "ping" }] }],
      tools: [],
      stream,
      maxTokens: outputBound,
    },
    protocol,
    model,
  );
  return { clientBody, outputBound };
}

function endpointPathname(path: string | undefined): string | undefined {
  return path === undefined ? undefined : new URL(path, "https://provider.invalid").pathname;
}

export function upstreamProtocolFor(
  resolved: ResolvedProvider,
  clientOp: Operation,
  upstreamModel: string,
  isStream = false,
  pathOverride?: ProviderAdapterOverrides["path_override"],
  extraQuery?: Record<string, string>,
  protocolOverride?: Protocol,
): Protocol | null {
  if (!isConversationalOperation(clientOp)) return null;
  if (protocolOverride) return protocolOverride;
  const dialect = resolved.config.base_dialect;
  if (resolved.kind === "DECLARATIVE") {
    const { config } = resolved;
    const { endpoints } = config;
    const endpoint = endpoints[clientOp] ?? endpoints.default;
    function address(
      operation: Operation,
      streaming: boolean,
      override?: ProviderAdapterOverrides["path_override"],
      preserveSelectors = false,
    ) {
      const url = renderEndpointUrl({
        baseUrl: "https://provider.invalid",
        config,
        operation,
        upstreamModel,
        isStream: streaming,
        pathOverride: override,
      });
      for (const [key, value] of Object.entries(extraQuery ?? {})) {
        if (!preserveSelectors || !url.searchParams.has(key)) url.searchParams.set(key, value);
      }
      url.searchParams.sort();
      return url.pathname + url.search;
    }
    function matchesDeclaredAddress(actual: string, operation: Operation, streaming: boolean) {
      try {
        return actual === address(operation, streaming, undefined, true);
      } catch {
        return false;
      }
    }
    function declaredProtocol(template: typeof endpoint, streaming: boolean) {
      return streaming
        ? (template?.stream_protocol ?? (template?.stream_path ? undefined : template?.protocol))
        : template?.protocol;
    }
    const protocol = declaredProtocol(endpoint, isStream);
    if (pathOverride !== undefined || Object.keys(extraQuery ?? {}).length) {
      const actual = address(clientOp, isStream, pathOverride);
      if (protocol && matchesDeclaredAddress(actual, clientOp, isStream)) return protocol;
      for (const operation of protocols) {
        for (const streaming of [isStream, !isStream]) {
          const candidate = declaredProtocol(endpoints[operation], streaming);
          if (candidate && matchesDeclaredAddress(actual, operation, streaming)) return candidate;
        }
      }
    } else if (protocol) return protocol;
    if (dialect === "openai_chat" || dialect === "openai_responses") {
      const path = endpointPathname(
        resolveEndpointPath(endpoint, {
          operation: clientOp,
          upstreamModel,
          isStream,
          pathOverride,
        }),
      );
      if (path && /\/responses\/?$/.test(path)) return "responses";
      if (path && /\/chat\/completions\/?$/.test(path)) return "chat";
      if (dialect === "openai_chat" && clientOp === "responses" && endpoints.responses) {
        if (endpoints.chat ?? endpoints.default) {
          const responses = address(clientOp, isStream, pathOverride);
          if (
            matchesDeclaredAddress(responses, "chat", false) ||
            matchesDeclaredAddress(responses, "chat", true)
          )
            return "chat";
        }
        return "responses";
      }
    }
  }
  if (dialect === "anthropic_messages") return "messages";
  if (dialect === "gemini") return "gemini";
  if (dialect === "openai_chat") return "chat";
  if (dialect === "openai_responses") return "responses";
  return null;
}

function usesClientRequestInput(resolved: ResolvedProvider): boolean {
  return (
    resolved.kind === "WASM" &&
    resolved.config.request_input === "client" &&
    resolved.config.base_dialect !== "passthrough"
  );
}

function capCompletionOutput(body: Record<string, unknown>, bound: number): void {
  const requested = body.max_tokens;
  body.max_tokens =
    typeof requested === "number" && Number.isSafeInteger(requested) && requested > 0
      ? Math.min(requested, bound)
      : bound;
  clearExactProperty(body, "max_tokens");
}

function chatOutputField(body: Record<string, unknown>) {
  return "max_tokens" in body && !("max_completion_tokens" in body)
    ? "max_tokens"
    : "max_completion_tokens";
}

function geminiOutputField(body: Record<string, unknown>) {
  const config = readGeminiGenerationConfig(body, rejectGeminiField);
  const usesSnake = config === body.generation_config;
  const configKey = usesSnake ? "generation_config" : "generationConfig";
  const fieldKey =
    usesSnake || ("max_output_tokens" in config && !("maxOutputTokens" in config))
      ? "max_output_tokens"
      : "maxOutputTokens";
  return { config, usesSnake, configKey, fieldKey };
}

export function knownOutputLimitPath(body: Record<string, unknown>, protocol: Protocol): string {
  if (protocol === "chat") return chatOutputField(body);
  if (protocol === "responses") return "max_output_tokens";
  if (protocol === "messages") return "max_tokens";
  const { configKey, fieldKey } = geminiOutputField(body);
  return configKey + "." + fieldKey;
}

export function capKnownOutput(
  body: Record<string, unknown>,
  protocol: Protocol,
  bound: number,
): void {
  const cap = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? Math.min(value, bound)
      : bound;
  if (protocol === "chat") {
    const name = chatOutputField(body);
    body[name] = cap(body[name]);
    clearExactProperty(body, name);
    if (name === "max_completion_tokens") delete body.max_tokens;
  } else if (protocol === "responses") {
    body.max_output_tokens = cap(body.max_output_tokens);
    clearExactProperty(body, "max_output_tokens");
  } else if (protocol === "messages") {
    body.max_tokens = cap(body.max_tokens);
    clearExactProperty(body, "max_tokens");
  } else {
    const { config, usesSnake, configKey, fieldKey } = geminiOutputField(body);
    const otherFieldKey =
      fieldKey === "max_output_tokens" ? "maxOutputTokens" : "max_output_tokens";
    const nextConfig: Record<string, unknown> = {
      ...config,
      [fieldKey]: cap(config[fieldKey] ?? config[otherFieldKey]),
    };
    delete nextConfig[otherFieldKey];
    body[configKey] = copyExact(config, nextConfig);
    delete body[usesSnake ? "generationConfig" : "generation_config"];
    clearExactProperty(body[configKey] as object, fieldKey);
  }
}

export function normalizeProviderRequestParameters(
  resolved: ResolvedProvider,
  profile: ProviderModelProfile | undefined,
  operation: Operation,
  upstreamProtocol: Protocol | null,
  body: Record<string, unknown>,
  policy?: RequestPolicy,
) {
  if (!isConversationalOperation(operation)) return;
  const rules = profile?.request_aliases?.[operation];
  if (!rules?.length) return;
  if (
    !upstreamProtocol ||
    usesClientRequestInput(resolved) ||
    resolved.config.base_dialect === "passthrough"
  ) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Provider does not use shared request parameter aliases",
    );
  }
  const normalized = applyRequestParameterAliases(body, rules);
  if (!normalized.aliases.length) return;
  if (policy) {
    validateRequestPolicy(body, policy);
    validateRequestPolicy(normalized.body, policy);
    if (normalized.canonicalPolicyFields)
      validateRequestPolicy(normalized.canonicalPolicyFields, policy);
  }
  const reasoning = profile?.reasoning_by_protocol?.[upstreamProtocol] ?? profile?.reasoning;
  if (normalized.reasoningOff && !supportsExplicitThinkingOff(reasoning, upstreamProtocol)) {
    throw new ModelError(
      422,
      "unsupported_capability",
      "Target model cannot accept explicit thinking disable",
    );
  }
  return normalized;
}

export function prepareProviderPayload(options: {
  resolved: ResolvedProvider;
  merged: MergedProviderOverrides;
  operation: Operation;
  upstreamProtocol: Protocol | null;
  upstreamModel: string;
  clientBody: Record<string, unknown>;
  isStream: boolean;
  outputBound?: number;
  conversionMode?: ConversionMode;
  requestPolicy?: RequestPolicy;
  projectPricingInput?: boolean;
  canMutateClientBody?: boolean;
  onFieldDropped?: (source: Protocol, target: Protocol, field: string) => void;
  onFieldRejected?: (source: Protocol, target: Protocol, field: string) => void;
}): {
  payload: Record<string, unknown>;
  ruleHeaders?: Record<string, string>;
  pricingInput?: Record<string, unknown>;
  droppedFields: string[];
  eagerInputTools?: ReadonlySet<string>;
  responsesToolBindings?: ResponsesToolBindings;
  thinkingDisplay?: ThinkingDisplay;
  aliases?: { source: string; target: string }[];
  preservation?: ParameterPreservation;
} {
  const { resolved, merged, operation, upstreamProtocol, upstreamModel, isStream } = options;
  const droppedFields: string[] = [];
  let eagerInputTools: Set<string> | undefined;
  let responsesToolBindings: ResponsesToolBindings | undefined;
  let thinkingDisplay: ThinkingDisplay | undefined;
  let payload: Record<string, unknown>;
  let ruleHeaders: Record<string, string> | undefined;
  const clientWire = usesClientRequestInput(resolved);
  const profile = merged.modelProfile;
  const reasoningProfile =
    (upstreamProtocol && profile?.reasoning_by_protocol?.[upstreamProtocol]) || profile?.reasoning;
  const normalizedParameters = normalizeProviderRequestParameters(
    resolved,
    profile,
    operation,
    upstreamProtocol,
    options.clientBody,
    options.requestPolicy,
  );
  const clientBody = normalizedParameters?.body ?? options.clientBody;
  const streamMessageTools =
    isStream &&
    operation === "messages" &&
    (upstreamProtocol === "responses" || upstreamProtocol === "chat");
  const needsOriginalClientBody =
    merged.binary_response?.operation === operation ||
    Boolean(
      merged.requestRules?.some(
        (rule) =>
          Boolean(rule.body_transforms?.length) &&
          (rule.operation === undefined || rule.operation === operation) &&
          (rule.upstreamModel === undefined || rule.upstreamModel === upstreamModel),
      ),
    );
  let reasoningOff = normalizedParameters?.reasoningOff ?? false;
  if (!clientWire && isConversationalOperation(operation) && upstreamProtocol) {
    if (operation === upstreamProtocol) {
      payload =
        options.canMutateClientBody && !needsOriginalClientBody
          ? clientBody
          : copyExact(clientBody, { ...clientBody });
    } else {
      const conversion: EncodeRequestOptions = {
        mode: options.conversionMode ?? "strict",
        droppedFields,
      };
      const { onFieldDropped, onFieldRejected, outputBound } = options;
      if (onFieldDropped)
        conversion.onFieldDropped = (field, metricField) =>
          onFieldDropped(operation, upstreamProtocol, metricField ?? field);
      if (onFieldRejected)
        conversion.onFieldRejected = (field) => onFieldRejected(operation, upstreamProtocol, field);
      if (reasoningProfile) conversion.reasoningProfile = reasoningProfile;
      const audioFormats =
        upstreamProtocol === "messages"
          ? undefined
          : profile?.input_audio_formats?.[upstreamProtocol];
      if (audioFormats) conversion.audioInputFormats = audioFormats;
      if (outputBound !== undefined) conversion.defaultMaxTokens = outputBound;
      if (resolved.kind === "DECLARATIVE" && resolved.config.reasoning_field) {
        conversion.reasoningField = resolved.config.reasoning_field;
      }
      const messagesCompat =
        operation === "messages" &&
        upstreamProtocol === "chat" &&
        resolved.kind === "DECLARATIVE" &&
        merged.messages_compat &&
        merged.chatReasoningPath?.length === 1
          ? resolveMessagesCompatibility(clientBody, merged.messages_compat)
          : undefined;
      const normalized = decodeRequest(
        clientBody,
        operation,
        messagesCompat ? { ...conversion, ...messagesCompat } : conversion,
      );
      normalized.stream = isStream;
      responsesToolBindings = normalized.responsesToolBindings;
      payload = encodeRequest(normalized, upstreamProtocol, upstreamModel, conversion);
      if (
        upstreamProtocol === "chat" &&
        reasoningProfile?.kind === "effort" &&
        reasoningProfile.chat_disable_via &&
        optionalObject(payload.thinking).type === "disabled"
      ) {
        reasoningOff = true;
      }
      thinkingDisplay = normalized.thinkingDisplay;
      if (streamMessageTools) {
        for (const tool of normalized.tools) {
          if (tool.eagerInputStreaming) (eagerInputTools ??= new Set()).add(tool.name);
        }
      }
    }
  } else {
    payload =
      options.canMutateClientBody && !needsOriginalClientBody
        ? clientBody
        : copyExact(clientBody, { ...clientBody });
    if (
      clientWire &&
      isConversationalOperation(operation) &&
      upstreamProtocol &&
      operation !== upstreamProtocol
    ) {
      if (operation === "messages") {
        const display = optionalObject(clientBody.thinking).display;
        if (display === "summarized" || display === "omitted") thinkingDisplay = display;
        if (streamMessageTools && Array.isArray(clientBody.tools)) {
          for (const rawTool of clientBody.tools) {
            const tool = optionalObject(rawTool);
            if (tool.eager_input_streaming === true && typeof tool.name === "string" && tool.name) {
              (eagerInputTools ??= new Set()).add(tool.name);
            }
          }
        }
      } else if (operation === "gemini") {
        const gen = optionalObject(clientBody.generationConfig ?? clientBody.generation_config);
        const tc = optionalObject(gen.thinkingConfig ?? gen.thinking_config);
        if (tc.includeThoughts === false || tc.include_thoughts === false) {
          thinkingDisplay = "omitted";
        }
      }
    }
  }

  if (
    !clientWire &&
    upstreamProtocol === "chat" &&
    reasoningProfile?.kind === "effort" &&
    reasoningProfile.chat_disable_via &&
    payload.reasoning_effort === "none"
  ) {
    const original = payload.thinking;
    if (
      !isUnset(original) &&
      (Object.keys(optionalObject(original)).length !== 1 ||
        optionalObject(original).type !== "disabled")
    ) {
      throw new ModelError(400, "invalid_request", "Conflicting request parameter thinking");
    }
    delete payload.reasoning_effort;
    payload.thinking = { type: "disabled" };
    reasoningOff = true;
  }
  const aliasedValues =
    normalizedParameters && upstreamProtocol
      ? captureAliasedParameters(payload, upstreamProtocol, normalizedParameters.aliases)
      : undefined;
  const hasTransforms = merged.request_transforms.length > 0;
  const protocol = upstreamProtocol ?? (isConversationalOperation(operation) ? operation : null);
  if (
    !clientWire &&
    options.outputBound !== undefined &&
    protocol &&
    (hasTransforms || !upstreamProtocol)
  ) {
    capKnownOutput(payload, protocol, options.outputBound);
  }
  const requestUsage =
    resolved.kind === "DECLARATIVE" ? resolved.config.include_stream_usage_option : undefined;
  if (
    isStream &&
    upstreamProtocol === "chat" &&
    (requestUsage ?? (!clientWire && operation !== upstreamProtocol))
  ) {
    payload.stream_options = { ...optionalObject(payload.stream_options), include_usage: true };
  }
  if (resolved.kind === "DECLARATIVE") {
    const cfg = resolved.config;
    if (cfg.model_field === null) {
      delete payload.model;
    } else {
      const modelField = cfg.model_field ?? "model";
      payload[modelField] = upstreamModel;
      if (modelField !== "model") delete payload.model;
    }
    if (cfg.stream_field === null) {
      delete payload.stream;
    } else if (typeof cfg.stream_field === "string" && cfg.stream_field !== "stream") {
      payload[cfg.stream_field] = isStream;
      delete payload.stream;
    }
    if (hasTransforms) {
      payload = applyBodyTransforms(payload, merged.request_transforms);
    }
    if (merged.backfill_missing_reasoning_on_tool_turns) {
      backfillMissingReasoningOnToolTurns(payload, upstreamProtocol, cfg.reasoning_field);
    }
    if (merged.strip_custom_tool_type) {
      stripCustomToolType(payload, upstreamProtocol);
    }
    if (merged.binary_response) {
      prepareProviderBinaryRequest(merged.binary_response, operation, clientBody, payload);
    }
    if (merged.requestRules) {
      if (options.outputBound !== undefined && protocol)
        capKnownOutput(payload, protocol, options.outputBound);
      const result = applyProviderRequestRules(
        payload,
        merged.requestRules,
        operation,
        upstreamModel,
      );
      if (merged.binary_response && result.payload !== payload) {
        prepareProviderBinaryRequest(merged.binary_response, operation, clientBody, result.payload);
      }
      if (
        result.payload !== payload &&
        ["model", cfg.model_field ?? "model", "stream", cfg.stream_field ?? "stream"].some(
          (field) => result.payload[field] !== payload[field],
        )
      )
        throw new ModelError(
          422,
          "conversion_loss",
          "A conditional provider rule changed the model or stream binding",
        );
      payload = result.payload;
      ruleHeaders = result.headers;
    }
  } else if (!clientWire && hasTransforms) {
    payload = applyBodyTransforms(payload, merged.request_transforms);
  }

  if (!clientWire && options.outputBound !== undefined && upstreamProtocol) {
    capKnownOutput(payload, upstreamProtocol, options.outputBound);
  }
  if (!clientWire && options.outputBound !== undefined && operation === "completions") {
    capCompletionOutput(payload, options.outputBound);
  }
  let pricingInput: Record<string, unknown> | undefined;
  if (options.projectPricingInput) {
    pricingInput = payload;
    if (merged.pricing_attribute_paths) {
      const projected: Record<string, unknown> = {};
      for (const [attr, path] of Object.entries(merged.pricing_attribute_paths)) {
        const value = getAtPath(payload, path);
        if (value !== undefined) projected[attr] = value;
      }
      pricingInput = { ...pricingInput, ...projected };
    }
  }
  return {
    payload,
    ...(ruleHeaders && { ruleHeaders }),
    ...(pricingInput && { pricingInput }),
    droppedFields,
    ...(eagerInputTools && { eagerInputTools }),
    ...(responsesToolBindings && { responsesToolBindings }),
    ...(thinkingDisplay && { thinkingDisplay }),
    ...(normalizedParameters && { aliases: normalizedParameters.aliases }),
    ...((reasoningOff || aliasedValues) && {
      preservation: {
        ...(reasoningOff && { reasoningOff: true }),
        ...(aliasedValues && { aliases: aliasedValues }),
      },
    }),
  };
}

export function prepareWasmProviderPayload(
  resolved: ResolvedProvider,
  merged: MergedProviderOverrides,
  body: Record<string, unknown>,
  operation: Operation,
  protocol: Protocol | null,
  outputBound?: number,
): Record<string, unknown> {
  const payload = usesClientRequestInput(resolved)
    ? applyBodyTransforms(body, merged.request_transforms)
    : body;
  if (outputBound !== undefined && protocol) capKnownOutput(payload, protocol, outputBound);
  if (
    outputBound !== undefined &&
    operation === "completions" &&
    resolved.config.base_dialect !== "passthrough"
  ) {
    capCompletionOutput(payload, outputBound);
  }
  return payload;
}
