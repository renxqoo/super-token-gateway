import type { ReasoningProfile } from "../provider/config.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";
import { isPlainObject, optionalObject } from "../values/errors.ts";
import { copyExact } from "./json.ts";
import type { ConversionMode, EncodeRequestOptions, NormalRequest } from "./request-policy.ts";

export const geminiThinkingPath = "generationConfig.thinkingConfig";
export const geminiThinkingLevels = ["MINIMAL", "LOW", "MEDIUM", "HIGH", "XHIGH"] as const;
type GeminiThinkingLevel = (typeof geminiThinkingLevels)[number];

export type GeminiThinkingConfig = {
  thinkingLevel?: GeminiThinkingLevel;
  thinkingBudget?: number;
  includeThoughts?: boolean;
};

function encodeGeminiThinking(
  profile: ReasoningProfile | undefined,
  effort: string,
  outputLimit: number,
  reject: () => never,
): GeminiThinkingConfig {
  if (profile?.kind === "level") {
    const level = geminiThinkingLevels.find((value) => value.toLowerCase() === effort);
    if (level === undefined || !profile.values.includes(effort)) return reject();
    return { thinkingLevel: level };
  }
  if (profile?.kind !== "budget") return reject();
  return { thinkingBudget: encodeThinkingBudget(profile, effort, outputLimit, reject) };
}

function encodeThinkingBudget(
  profile: Extract<ReasoningProfile, { kind: "budget" }>,
  effort: string,
  outputLimit: number,
  reject: () => never,
): number {
  if (effort === "none") return profile.can_disable ? 0 : reject();
  const requested =
    profile.budgets && Object.hasOwn(profile.budgets, effort)
      ? profile.budgets[effort]
      : effort === "minimal"
        ? profile.minimum
        : undefined;
  if (requested === undefined) return reject();
  const thinkingBudget = Math.min(requested, outputLimit - 1);
  if (thinkingBudget < profile.minimum) return reject();
  return thinkingBudget;
}

function convertGeminiThinking(
  thinking: GeminiThinkingConfig,
  target: Exclude<Protocol, "gemini">,
  mode: ConversionMode,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
): string | undefined {
  if (thinking.includeThoughts !== undefined && target !== "responses") {
    const field = `${geminiThinkingPath}.includeThoughts`;
    if (mode === "strict") unsupported(field);
    recordDrop(field);
  }
  if (thinking.thinkingLevel) return thinking.thinkingLevel.toLowerCase();
  const budget = thinking.thinkingBudget;
  if (budget === undefined) return undefined;
  if (budget === 0) return "none";
  const field = `${geminiThinkingPath}.thinkingBudget`;
  if (mode === "strict") return unsupported(field);
  recordDrop(field);
  return undefined;
}

export function encodeRequestReasoning(
  request: NormalRequest,
  target: Protocol,
  payload: Record<string, unknown>,
  options: EncodeRequestOptions,
  mode: ConversionMode,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
): void {
  if (
    request.reasoningEffort === undefined &&
    request.geminiThinking === undefined &&
    request.thinkingDisplay === undefined &&
    !request.adaptiveThinking
  )
    return;
  const profile = options.reasoningProfile;
  const display = request.thinkingDisplay;
  const adaptiveMessages = target === "messages" && profile?.kind === "effort" && profile.adaptive;
  if (request.adaptiveThinking && request.reasoningEffort === undefined) {
    if (adaptiveMessages) {
      payload.thinking = { type: "adaptive", ...(display !== undefined && { display }) };
      return;
    }
    if (profile?.kind === "unsupported" || profile?.adaptive_by_default !== true) {
      if (mode === "strict") unsupported("thinking.type");
      recordDrop("thinking.type");
    }
  }
  if (
    !request.geminiThinking &&
    ((target === "chat" && display === "summarized") ||
      (target === "messages" && display !== undefined && !adaptiveMessages))
  ) {
    unsupported("thinking.display");
  }
  const field =
    request.reasoningEffortField ??
    (display === "summarized" ? "thinking.display" : "reasoning_effort");
  const reject = () => unsupported(field);
  if (target === "gemini") {
    const thinking =
      request.geminiThinking ??
      (request.reasoningEffort === undefined
        ? undefined
        : encodeGeminiThinking(
            profile,
            request.reasoningEffort,
            Math.min(request.maxTokens ?? Infinity, options.defaultMaxTokens ?? Infinity),
            reject,
          ));
    if (display === "summarized") {
      if (profile?.kind === "unsupported") unsupported("thinking.display");
      payload.thinkingConfig = { ...thinking, includeThoughts: true };
    } else if (thinking) {
      payload.thinkingConfig =
        display === "omitted" ? { ...thinking, includeThoughts: false } : thinking;
    }
    return;
  }

  const effort = request.geminiThinking
    ? convertGeminiThinking(request.geminiThinking, target, mode, recordDrop, unsupported)
    : request.reasoningEffort;
  const summarize =
    target === "responses" &&
    effort !== "none" &&
    (request.geminiThinking
      ? request.geminiThinking.includeThoughts === true
      : display === "summarized" || (effort !== undefined && display === undefined));
  if (effort === undefined && !summarize) return;
  if (
    target === "messages" &&
    effort === "minimal" &&
    profile?.kind !== "budget" &&
    !(profile?.kind === "effort" && profile.values?.includes(effort))
  ) {
    unsupported(request.geminiThinking ? `${geminiThinkingPath}.thinkingLevel` : field);
  }
  if (
    profile?.kind === "unsupported" ||
    (profile?.kind === "effort" && effort === "none" && profile.can_disable === false) ||
    (effort !== undefined &&
      (profile?.kind === "level" ||
        (profile?.kind === "budget" && target !== "messages") ||
        (profile?.kind === "effort" && profile.values && !profile.values.includes(effort))))
  ) {
    reject();
  }
  if (target === "chat") {
    if (effort === "none" && profile?.kind === "effort" && profile.chat_disable_via) {
      payload.thinking = { type: "disabled" };
    } else {
      payload.reasoning_effort = effort;
    }
  } else if (target === "responses") {
    payload.reasoning = {
      ...(effort !== undefined ? { effort } : {}),
      ...(summarize ? { summary: "auto" } : {}),
    };
  } else if (profile?.kind === "budget") {
    const outputLimit =
      request.maxTokens !== undefined
        ? Math.min(request.maxTokens, options.defaultMaxTokens ?? Infinity)
        : (options.defaultMaxTokens ?? 32768);
    const budget = encodeThinkingBudget(profile, effort!, outputLimit, reject);
    payload.thinking =
      budget === 0 ? { type: "disabled" } : { type: "enabled", budget_tokens: budget };
  } else if (effort === "none") {
    payload.thinking = { type: "disabled" };
  } else {
    payload.output_config = { effort };
    if (adaptiveMessages)
      payload.thinking = { type: "adaptive", ...(display !== undefined && { display }) };
  }
}

export function wireReasoningEffort(
  protocol: Exclude<Protocol, "gemini">,
  body: Record<string, unknown>,
): unknown {
  if (protocol === "chat") return body.reasoning_effort;
  if (protocol === "responses") return optionalObject(body.reasoning).effort;
  return optionalObject(body.output_config).effort;
}

export function requestsExplicitReasoning(
  protocol: Protocol,
  body: Record<string, unknown>,
): boolean {
  if (protocol === "gemini") {
    const generation = optionalObject(body.generationConfig ?? body.generation_config);
    const config = optionalObject(generation.thinkingConfig ?? generation.thinking_config);
    const level = config.thinkingLevel ?? config.thinking_level;
    const budget = config.thinkingBudget ?? config.thinking_budget;
    return (
      (typeof level === "string" && level.length > 0) ||
      (typeof budget === "number" && Number.isSafeInteger(budget) && budget > 0)
    );
  }
  const effort = wireReasoningEffort(protocol, body);
  return (
    (typeof effort === "string" && effort.length > 0 && effort !== "none") ||
    (protocol === "messages" && optionalObject(body.thinking).type === "enabled")
  );
}

export function defaultReasoningFields(
  body: Record<string, unknown>,
  operation: Operation,
): Record<string, unknown> {
  if (operation === "chat") {
    return body.reasoning_effort === undefined && body.thinking === undefined
      ? { reasoning_effort: "medium" }
      : {};
  }
  if (operation === "responses") {
    if (body.reasoning === undefined) return { reasoning: { effort: "medium" } };
    if (isPlainObject(body.reasoning) && body.reasoning.effort === undefined) {
      return { reasoning: copyExact(body.reasoning, { ...body.reasoning, effort: "medium" }) };
    }
    return {};
  }
  if (operation === "messages") {
    if (body.thinking !== undefined) return {};
    if (body.output_config === undefined) return { output_config: { effort: "medium" } };
    if (isPlainObject(body.output_config) && body.output_config.effort === undefined) {
      return {
        output_config: copyExact(body.output_config, { ...body.output_config, effort: "medium" }),
      };
    }
    return {};
  }
  if (operation === "gemini") {
    const hasCamel = body.generationConfig !== undefined;
    const hasSnake = body.generation_config !== undefined;
    if (hasCamel && hasSnake) return {};
    if (hasSnake) {
      if (!isPlainObject(body.generation_config)) return {};
      const gen = body.generation_config;
      if (gen.thinkingConfig !== undefined || gen.thinking_config !== undefined) return {};
      return {
        generation_config: copyExact(gen, {
          ...gen,
          thinking_config: { thinking_level: "MEDIUM" },
        }),
      };
    }
    if (hasCamel && !isPlainObject(body.generationConfig)) return {};
    const gen = isPlainObject(body.generationConfig) ? body.generationConfig : {};
    if (gen.thinkingConfig !== undefined || gen.thinking_config !== undefined) return {};
    const nextGen = { ...gen, thinkingConfig: { thinkingLevel: "MEDIUM" } };
    return {
      generationConfig: isPlainObject(body.generationConfig)
        ? copyExact(body.generationConfig, nextGen)
        : nextGen,
    };
  }
  return {};
}
