import type { Protocol, ReasoningProfile } from "@gateway/kernel";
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
