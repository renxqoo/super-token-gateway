import { ModelError, optionalObject } from "./values/errors.ts";
import {
  hostedToolDimensions,
  type HostedToolDimension,
  type Operation,
  type Usage,
} from "./values/vocabulary.ts";
import { numberLiteral } from "./protocol/json.ts";

export function hasValue(value: unknown): boolean {
  return value !== undefined && value !== null;
}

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
