import { ModelError, optionalObject } from "./values/errors.ts";
import {
  hostedToolDimensions,
  isConversationalOperation,
  isImageOperation,
  type AttrValue,
  type HostedToolDimension,
  type Operation,
  type Usage,
} from "./values/vocabulary.ts";
import { numberLiteral } from "./protocol/json.ts";
import {
  isClientToolSearch,
  isResponsesNamespace,
  responsesToolLists,
} from "./protocol/responses-tools.ts";

const clientMessageTools = /^(?:custom|(?:bash|text_editor|computer|memory)_\d{8})$/;
const clientResponseTools = new Set([
  "function",
  "custom",
  "computer_use_preview",
  "local_shell",
  "apply_patch",
]);
const clientGeminiTools = new Set([
  "functionDeclarations",
  "function_declarations",
  "computerUse",
  "computer_use",
]);
const standardServiceTiers = new Set(["auto", "default"]);
const standardGeminiServiceTiers = new Set([
  "standard",
  "STANDARD",
  "unspecified",
  "UNSPECIFIED",
  "auto",
  "default",
]);

const outputBoundFields: Record<
  "chat" | "completions" | "responses" | "messages" | "gemini",
  ReadonlySet<string>
> = {
  chat: new Set(["max_completion_tokens", "max_tokens"]),
  completions: new Set(["max_tokens"]),
  responses: new Set(["max_output_tokens"]),
  messages: new Set(["max_tokens"]),
  gemini: new Set([
    "generationConfig.maxOutputTokens",
    "generationConfig.max_output_tokens",
    "generation_config.maxOutputTokens",
    "generation_config.max_output_tokens",
  ]),
};

const outputBoundCandidates = [
  ["max_completion_tokens", "max_completion_tokens", "body"],
  ["max_tokens", "max_tokens", "body"],
  ["max_output_tokens", "max_output_tokens", "body"],
  ["generationConfig.maxOutputTokens", "maxOutputTokens", "generationConfig"],
  ["generationConfig.max_output_tokens", "max_output_tokens", "generationConfig"],
  ["generation_config.maxOutputTokens", "maxOutputTokens", "generation_config"],
  ["generation_config.max_output_tokens", "max_output_tokens", "generation_config"],
] as const;

export function observedOutputLimit(
  body: Record<string, unknown>,
  operation: Operation,
): string | undefined {
  if (
    operation !== "chat" &&
    operation !== "completions" &&
    operation !== "responses" &&
    operation !== "messages" &&
    operation !== "gemini"
  )
    return undefined;
  const fields = outputBoundFields[operation];
  for (const [path, key, source] of outputBoundCandidates) {
    if (!fields.has(path)) continue;
    const container = source === "body" ? body : optionalObject(body[source]);
    const raw = numberLiteral(container, key) ?? container[key];
    if (typeof raw === "number" && Number.isSafeInteger(raw) && raw > 0) return String(raw);
    if (typeof raw === "string" && /^[1-9][0-9]{0,19}$/.test(raw)) return raw;
  }
}

function validatePositiveOutputBound(
  parent: Record<string, unknown>,
  key: string,
  field: string,
): number {
  const raw = parent[key];
  if (
    typeof raw !== "number" ||
    !Number.isSafeInteger(raw) ||
    raw <= 0 ||
    numberLiteral(parent, key) !== undefined
  ) {
    throw new ModelError(400, "invalid_request", `${field} must be a positive integer`);
  }
  return raw;
}

export function explicitThinkingMinOutputTokens(
  operation: Operation,
  body: Record<string, unknown>,
): number {
  if (operation === "messages") {
    const thinking = optionalObject(body.thinking);
    if (
      thinking.type === "enabled" &&
      typeof thinking.budget_tokens === "number" &&
      Number.isSafeInteger(thinking.budget_tokens) &&
      thinking.budget_tokens > 0 &&
      thinking.budget_tokens < Number.MAX_SAFE_INTEGER &&
      numberLiteral(thinking, "budget_tokens") === undefined
    ) {
      return thinking.budget_tokens + 1;
    }
    return 0;
  }
  if (operation === "gemini") {
    if (hasValue(body.generationConfig) && hasValue(body.generation_config)) return 0;
    const gen = optionalObject(body.generationConfig ?? body.generation_config);
    if (hasValue(gen.thinkingConfig) && hasValue(gen.thinking_config)) return 0;
    const tc = optionalObject(gen.thinkingConfig ?? gen.thinking_config);
    if (hasValue(tc.thinkingBudget) && hasValue(tc.thinking_budget)) return 0;
    const key = hasValue(tc.thinkingBudget) ? "thinkingBudget" : "thinking_budget";
    const budget = tc[key];
    if (
      typeof budget === "number" &&
      Number.isSafeInteger(budget) &&
      budget > 0 &&
      budget < Number.MAX_SAFE_INTEGER &&
      numberLiteral(tc, key) === undefined
    ) {
      return budget + 1;
    }
  }
  return 0;
}

export function resolveOutputReservationBounds(
  body: Record<string, unknown>,
  operation: Operation,
  modelOutputLimit: number,
  defaultOmittedMaxOutputTokens = 0,
  hardModelOutputLimit?: number,
): { outputBound: number; maxOutputBound: number } {
  if (
    operation !== "chat" &&
    operation !== "completions" &&
    operation !== "responses" &&
    operation !== "messages" &&
    operation !== "gemini"
  ) {
    return { outputBound: modelOutputLimit, maxOutputBound: modelOutputLimit };
  }

  if (
    operation === "gemini" &&
    hasValue(body.generationConfig) &&
    hasValue(body.generation_config)
  ) {
    throw new ModelError(
      400,
      "invalid_request",
      "Cannot specify both generationConfig and generation_config",
    );
  }
  const containers = {
    body,
    generationConfig: hasValue(body.generationConfig)
      ? optionalObject(body.generationConfig)
      : undefined,
    generation_config: hasValue(body.generation_config)
      ? optionalObject(body.generation_config)
      : undefined,
  };
  const allowed = outputBoundFields[operation];
  let selected: (typeof outputBoundCandidates)[number] | undefined;
  let duplicateFields: string[] | undefined;
  for (const candidate of outputBoundCandidates) {
    const [field, key, container] = candidate;
    if (!hasValue(containers[container]?.[key])) continue;
    if (!allowed.has(field)) {
      throw new ModelError(
        400,
        "invalid_request",
        `Output token bound field ${field} is not valid for ${operation}`,
      );
    }
    if (selected) (duplicateFields ??= [selected[0]]).push(field);
    else selected = candidate;
  }
  if (duplicateFields) {
    throw new ModelError(
      400,
      "invalid_request",
      `Multiple output token bound fields specified: ${duplicateFields.join(", ")}`,
    );
  }
  if (selected) {
    const [field, key, container] = selected;
    const requested = validatePositiveOutputBound(containers[container]!, key, field);
    if (
      hardModelOutputLimit !== undefined &&
      hardModelOutputLimit > 0 &&
      requested > hardModelOutputLimit
    ) {
      throw new ModelError(
        400,
        "invalid_request",
        `Requested ${field} (${requested}) exceeds model max_output_tokens (${hardModelOutputLimit})`,
      );
    }
    const outputBound = Math.min(requested, modelOutputLimit);
    return { outputBound, maxOutputBound: outputBound };
  }
  if (defaultOmittedMaxOutputTokens > 0) {
    const floor = Math.max(
      defaultOmittedMaxOutputTokens,
      explicitThinkingMinOutputTokens(operation, body),
    );
    return { outputBound: Math.min(floor, modelOutputLimit), maxOutputBound: modelOutputLimit };
  }
  return { outputBound: modelOutputLimit, maxOutputBound: modelOutputLimit };
}

function classifyHostedTool(
  value: unknown,
  operation: Operation,
): HostedToolDimension | "client" | "unknown" {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return "unknown";
  const tool = value as Record<string, unknown>;
  if (operation === "gemini") {
    const keys = Object.keys(tool);
    if (keys.length === 0) return "unknown";
    if (keys.every((key) => clientGeminiTools.has(key))) return "client";
    if (keys.every((key) => key === "googleSearch" || key === "google_search")) {
      return "web_search_calls";
    }
    if (keys.every((key) => key === "codeExecution" || key === "code_execution")) {
      return "code_interpreter_sessions";
    }
    return "unknown";
  }
  if (operation === "chat") {
    if (tool.type === "function" || tool.type === "custom") return "client";
    return "unknown";
  }
  if (operation === "responses") {
    const type = String(tool.type ?? "");
    if (isResponsesNamespace(tool) || isClientToolSearch(tool)) return "client";
    if (type === "shell") {
      return optionalObject(tool.environment).type === "local" ? "client" : "unknown";
    }
    if (clientResponseTools.has(type)) return "client";
    if (
      type === "web_search" ||
      type === "web_search_preview" ||
      type.startsWith("web_search_preview_")
    ) {
      return "web_search_calls";
    }
    if (type === "code_interpreter") return "code_interpreter_sessions";
    if (type === "file_search") return "file_search_calls";
    return "unknown";
  }
  if (operation === "messages") {
    if (tool.type === undefined || clientMessageTools.test(String(tool.type))) return "client";
    const type = String(tool.type);
    if (/^web_search(?:_\d{8})?$/.test(type)) return "web_search_calls";
    if (/^code_execution(?:_\d{8})?$/.test(type)) return "code_interpreter_sessions";
    return "unknown";
  }
  return "unknown";
}

function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null;
}

function requestsMultipleCandidates(body: Record<string, unknown>, key: string): boolean {
  return hasValue(body[key]) && (body[key] !== 1 || numberLiteral(body, key) !== undefined);
}

export type MeteredRequestSignals = {
  serviceTier?: string;
  hasInvalidServiceTier: boolean;
  hostedTools: Set<HostedToolDimension>;
  hostedToolLimits?: HostedToolLimits;
  hasUnknownServerTool: boolean;
  attrs?: Record<string, AttrValue>;
  pricedAttributes?: Record<string, string>;
};

export type HostedToolLimits = {
  perDimension: Partial<Record<HostedToolDimension, number>>;
  total?: number;
};

export type MeteredValidationOptions = {
  allowPricedServiceTier?: boolean;
  allowPricedHostedTools?: boolean;
  requiredServiceTier?: string;
  allowPricedAttributes?: boolean;
  requiredPricingAttributes?: Record<string, string>;
  allowedHostedTools?: ReadonlySet<HostedToolDimension>;
  hostedToolLimits?: HostedToolLimits;
};

function optionalToolCallLimit(value: unknown): number | undefined {
  if (!hasValue(value)) return undefined;
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new MeteredRequestError("billing_ceiling", "Invalid hosted tool call limit");
  }
  return value;
}

export function hostedToolCallLimit(
  limits: HostedToolLimits | undefined,
  dimension: HostedToolDimension,
): number | undefined {
  const perDimension = limits?.perDimension[dimension];
  const total = limits?.total;
  return perDimension === undefined || total === undefined
    ? (perDimension ?? total)
    : Math.min(perDimension, total);
}

export type UsageAuthorization = {
  output_tokens?: string;
  pricing_attributes?: Record<string, string>;
  hosted_tools: Partial<Record<HostedToolDimension, string | null>>;
  total_tool_calls?: number;
};

export function missingPartitionEvidence(usage: Usage | undefined): string[] {
  return (["input_tokens", "cached_input_tokens", "output_tokens"] as const).filter(
    (dimension) => usage?.[dimension] === undefined,
  );
}

export function hasMessagePricingMismatch(
  reported: Record<string, string> | undefined,
  expected: Record<string, string> | undefined,
): boolean {
  return Object.entries(reported ?? {}).some(
    ([field, value]) =>
      value !== (expected?.[field] ?? (field === "speed" ? "standard" : "global")),
  );
}

export function usageAuthorizationViolation(
  usage: Usage,
  authorization: UsageAuthorization,
  checkOutput = true,
): string | undefined {
  const output = usage.output_tokens;
  if (
    checkOutput &&
    output !== undefined &&
    authorization.output_tokens !== undefined &&
    BigInt(output) > BigInt(authorization.output_tokens)
  )
    return `Output usage ${output} exceeds sent limit ${authorization.output_tokens}`;
  let totalToolCalls = 0n;
  for (const dimension of hostedToolDimensions) {
    const quantity = usage[dimension];
    if (quantity === undefined || quantity === "0") continue;
    const count = BigInt(quantity);
    totalToolCalls += count;
    const limit = authorization.hosted_tools[dimension];
    if (limit === undefined || (limit !== null && count > BigInt(limit)))
      return `Usage ${quantity} for ${dimension} exceeds request authorization`;
  }
  if (
    authorization.total_tool_calls !== undefined &&
    totalToolCalls > BigInt(authorization.total_tool_calls)
  )
    return `Hosted tool usage ${totalToolCalls} exceeds total request limit ${authorization.total_tool_calls}`;
}

export function inspectMeteredRequestSignals(
  body: Record<string, unknown>,
  operation: Operation,
): MeteredRequestSignals {
  const allowedServiceTiers =
    operation === "gemini" ? standardGeminiServiceTiers : standardServiceTiers;
  const serviceTierValues =
    operation === "gemini" ? [body.service_tier, body.serviceTier] : [body.service_tier];
  let serviceTier: string | undefined;
  let hasInvalidServiceTier = false;
  let hasStandardServiceTier = false;
  for (const tier of serviceTierValues) {
    if (!hasValue(tier)) continue;
    if (typeof tier !== "string") {
      hasInvalidServiceTier = true;
      break;
    }
    if (allowedServiceTiers.has(tier) || (operation === "messages" && tier === "standard_only")) {
      hasStandardServiceTier = true;
      continue;
    }
    const normalized = tier.trim().toLowerCase();
    if (!normalized || (serviceTier !== undefined && serviceTier !== normalized)) {
      hasInvalidServiceTier = true;
      break;
    }
    serviceTier = normalized;
  }
  hasInvalidServiceTier ||= hasStandardServiceTier && serviceTier !== undefined;

  const hostedTools = new Set<HostedToolDimension>();
  const toolsDisabled =
    body.tool_choice === "none" || optionalObject(body.tool_choice).type === "none";
  let webSearchLimit: number | undefined;
  let uncappedWebSearch = false;
  let hasUnknownServerTool = false;
  if (hasValue(body.web_search_options) && !toolsDisabled) {
    hostedTools.add("web_search_calls");
  }
  const toolLists =
    operation === "responses" ? responsesToolLists(body) : hasValue(body.tools) ? [body.tools] : [];
  for (const tools of toolLists) {
    if (!Array.isArray(tools)) {
      hasUnknownServerTool = true;
      break;
    } else {
      for (const tool of tools) {
        const classified = classifyHostedTool(tool, operation);
        if (classified === "unknown") {
          hasUnknownServerTool = true;
          break;
        }
        if (classified !== "client" && !toolsDisabled) {
          hostedTools.add(classified);
          if (operation === "messages" && classified === "web_search_calls") {
            const maxUses = optionalToolCallLimit(optionalObject(tool).max_uses);
            if (maxUses === undefined) uncappedWebSearch = true;
            else webSearchLimit = optionalToolCallLimit((webSearchLimit ?? 0) + maxUses);
          }
        }
      }
    }
  }

  const total =
    operation === "responses" && hostedTools.size > 0
      ? optionalToolCallLimit(body.max_tool_calls)
      : undefined;
  const maxSearches = uncappedWebSearch ? undefined : webSearchLimit;
  const hostedToolLimits =
    maxSearches !== undefined || total !== undefined
      ? {
          perDimension: maxSearches === undefined ? {} : { web_search_calls: maxSearches },
          ...(total !== undefined ? { total } : {}),
        }
      : undefined;

  const attrs: Record<string, AttrValue> = {};
  const pricedAttributes = operation === "messages" ? messagePricingAttributes(body) : undefined;
  if (pricedAttributes) Object.assign(attrs, pricedAttributes);
  const copyStringAttr = (key: string, source: Record<string, unknown> = body) => {
    const val = source[key];
    if (typeof val === "string" && val.length > 0 && val.length <= 120) {
      attrs[key] = val;
    }
  };
  const copyBoolAttr = (key: string, source: Record<string, unknown> = body) => {
    const val = source[key];
    if (typeof val === "boolean") attrs[key] = val;
  };

  if (isImageOperation(operation)) {
    copyStringAttr("size");
    copyStringAttr("quality");
    copyStringAttr("background");
    copyStringAttr("style");
  } else if (operation === "videos") {
    copyStringAttr("resolution");
    copyStringAttr("size");
    copyStringAttr("quality");
    copyStringAttr("mode");
    copyStringAttr("aspect_ratio");
    copyBoolAttr("has_audio");
  } else if (
    operation === "speech" ||
    operation === "transcription" ||
    operation === "translation"
  ) {
    copyStringAttr("response_format");
    copyStringAttr("voice");
  } else if (isConversationalOperation(operation)) {
    if (typeof body.reasoning_effort === "string" && body.reasoning_effort.length > 0) {
      attrs.reasoning_effort = body.reasoning_effort;
    } else {
      const reasoningObj = optionalObject(body.reasoning);
      if (typeof reasoningObj.effort === "string" && reasoningObj.effort.length > 0) {
        attrs.reasoning_effort = reasoningObj.effort;
      }
    }
    const thinking = optionalObject(body.thinking);
    if (thinking.type === "enabled" || thinking.type === "adaptive") {
      attrs.thinking_mode = true;
    }
  }

  return {
    ...(serviceTier !== undefined ? { serviceTier } : {}),
    hasInvalidServiceTier,
    hostedTools,
    ...(hostedToolLimits ? { hostedToolLimits } : {}),
    hasUnknownServerTool,
    ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
    ...(pricedAttributes && { pricedAttributes }),
  };
}

function messagePricingAttributes(
  body: Record<string, unknown>,
): Record<string, string> | undefined {
  const attributes: Record<string, string> = {};
  for (const [field, baseline] of [
    ["speed", "standard"],
    ["inference_geo", "global"],
  ] as const) {
    const value = body[field];
    if (value === undefined || value === null) continue;
    if (typeof value !== "string" || !/^[A-Za-z0-9_-]{1,64}$/.test(value))
      throw new MeteredRequestError("billing_ceiling", `Invalid ${field} pricing option`);
    if (value.toLowerCase() !== baseline) attributes[field] = value.toLowerCase();
  }
  return Object.keys(attributes).length ? attributes : undefined;
}

export class MeteredRequestError extends ModelError {
  constructor(code: "billing_ceiling" | "unmetered_context" | "unmetered_tool", message: string) {
    super(422, code, message);
  }
}

export function measureReservationInput(
  operation: Operation,
  body: Record<string, unknown>,
  chars: number | undefined,
) {
  return {
    inputCharacters: chars === undefined ? undefined : String(chars),
    images: operation === "images" || operation === "image_edits" ? Number(body.n ?? 1) : undefined,
  };
}

function reusesInterpreterContainer(body: Record<string, unknown>): boolean {
  for (const list of responsesToolLists(body)) {
    if (!Array.isArray(list)) continue;
    for (const raw of list) {
      const tool = optionalObject(raw);
      if (tool.type !== "code_interpreter") continue;
      if (
        typeof tool.container === "string" ||
        (Array.isArray(body.input) &&
          body.input.some((item) => optionalObject(item).type === "code_interpreter_call"))
      )
        return true;
    }
  }
  return false;
}

export function hasUnmeteredContext(body: Record<string, unknown>, operation: Operation): boolean {
  const edits =
    operation === "messages"
      ? optionalObject(body.context_management).edits
      : body.context_management;
  const compacts =
    (operation === "messages" || operation === "responses") &&
    Array.isArray(edits) &&
    edits.some((edit) => {
      const { type } = optionalObject(edit);
      return typeof type === "string" && (type === "compaction" || /^compact_\d{8}$/.test(type));
    });
  const reusesInterpreterSession = operation === "responses" && reusesInterpreterContainer(body);
  return (
    compacts ||
    reusesInterpreterSession ||
    (operation === "responses" &&
      (hasValue(body.previous_response_id) ||
        hasValue(body.conversation) ||
        hasValue(body.prompt) ||
        (Array.isArray(body.input) &&
          body.input.some((item) => optionalObject(item).type === "item_reference")))) ||
    (operation === "gemini" && (hasValue(body.cachedContent) || hasValue(body.cached_content))) ||
    (operation === "messages" && hasValue(body.container))
  );
}

export function validateMeterableContext(
  body: Record<string, unknown>,
  operation: Operation,
): void {
  if (hasUnmeteredContext(body, operation)) {
    throw new MeteredRequestError(
      "unmetered_context",
      "Server-managed context without a verifiable reservation is not supported",
    );
  }
}

export function validateMeteredRequest(
  body: Record<string, unknown>,
  operation: Operation,
  options?: MeteredValidationOptions,
): void {
  if (operation === "responses" && hasValue(body.background)) {
    if (typeof body.background !== "boolean") {
      throw new ModelError(400, "invalid_request", "background must be a boolean");
    }
    if (body.background) {
      throw new ModelError(
        422,
        "unsupported_capability",
        "Background Responses generation is not supported",
      );
    }
  }
  if (
    ((operation === "chat" || operation === "completions") &&
      requestsMultipleCandidates(body, "n")) ||
    (operation === "completions" &&
      (requestsMultipleCandidates(body, "best_of") ||
        (Array.isArray(body.prompt) &&
          body.prompt.length > 1 &&
          body.prompt.some((prompt) => typeof prompt !== "number")))) ||
    (operation === "gemini" &&
      [body.generationConfig, body.generation_config].some((value) => {
        const config = optionalObject(value);
        return (
          requestsMultipleCandidates(config, "candidateCount") ||
          requestsMultipleCandidates(config, "candidate_count")
        );
      }))
  ) {
    throw new MeteredRequestError("billing_ceiling", "Only one generation candidate is supported");
  }

  validateMeterableContext(body, operation);

  const signals = inspectMeteredRequestSignals(body, operation);
  const sentAttributes = Object.entries(signals.pricedAttributes ?? {});
  const requiredAttributes = Object.entries(options?.requiredPricingAttributes ?? {});
  if (
    options?.allowPricedAttributes !== true &&
    (sentAttributes.length !== requiredAttributes.length ||
      requiredAttributes.some(([key, value]) => value !== signals.pricedAttributes?.[key]))
  )
    throw new MeteredRequestError(
      "billing_ceiling",
      "Provider request cannot preserve the priced options",
    );
  if (
    options?.requiredServiceTier !== undefined &&
    (signals.hasInvalidServiceTier || options.requiredServiceTier !== signals.serviceTier)
  ) {
    throw new ModelError(
      422,
      "conversion_loss",
      "Provider request cannot preserve the priced service_tier",
    );
  }
  const serviceTierAllowed =
    !signals.serviceTier ||
    options?.allowPricedServiceTier === true ||
    options?.requiredServiceTier === signals.serviceTier;
  if (signals.hasInvalidServiceTier || !serviceTierAllowed) {
    throw new MeteredRequestError(
      "billing_ceiling",
      "Non-default service_tier without a billing dimension is not supported",
    );
  }

  const hostedToolsAllowed =
    signals.hostedTools.size === 0 ||
    options?.allowPricedHostedTools === true ||
    (options?.allowedHostedTools !== undefined &&
      [...signals.hostedTools].every((tool) => options.allowedHostedTools!.has(tool)));
  if (signals.hasUnknownServerTool || !hostedToolsAllowed) {
    throw new MeteredRequestError(
      "unmetered_tool",
      "Server-executed tools without a billing dimension are not supported",
    );
  }
  if (options?.allowedHostedTools) {
    for (const dimension of options.allowedHostedTools) {
      const cap = hostedToolCallLimit(options.hostedToolLimits, dimension);
      const sentCap = hostedToolCallLimit(signals.hostedToolLimits, dimension);
      if (!signals.hostedTools.has(dimension) || cap !== sentCap) {
        throw new ModelError(
          422,
          "conversion_loss",
          "Provider request cannot preserve hosted tool authorization",
        );
      }
    }
    const total = options.hostedToolLimits?.total;
    if (total !== undefined) {
      const sentTotal =
        signals.hostedToolLimits?.total ??
        [...signals.hostedTools].reduce(
          (sum, dimension) =>
            sum + (hostedToolCallLimit(signals.hostedToolLimits, dimension) ?? Infinity),
          0,
        );
      if (sentTotal !== total) {
        throw new ModelError(
          422,
          "conversion_loss",
          "Provider request cannot preserve the total hosted tool limit",
        );
      }
    }
  }
}
