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

const lowBudget = 1024;
const mediumBudget = 2048;
const effortBudgets = new Map([
  ["low", lowBudget],
  ["medium", mediumBudget],
  ["high", 4096],
]);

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
        : effortBudgets.get(effort);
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
  if (budget === -1) return undefined;
  if (budget <= lowBudget) return "low";
  return budget <= mediumBudget ? "medium" : "high";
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
  if (request.reasoningEffort === undefined && request.geminiThinking === undefined) return;
  const profile = options.reasoningProfile;
  const field = request.reasoningEffortField ?? "reasoning_effort";
  const reject = () => unsupported(field);
  if (target === "gemini") {
    payload.thinkingConfig =
      request.geminiThinking ??
      encodeGeminiThinking(
        profile,
        request.reasoningEffort!,
        Math.min(request.maxTokens ?? Infinity, options.defaultMaxTokens ?? Infinity),
        reject,
      );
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
      : effort !== undefined);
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
    profile?.kind === "level" ||
    (profile?.kind === "budget" && target !== "messages") ||
    (profile?.kind === "effort" &&
      profile.values &&
      effort !== undefined &&
      !profile.values.includes(effort))
  ) {
    reject();
  }
  if (target === "chat") {
    payload.reasoning_effort = effort;
  } else if (target === "responses") {
    payload.reasoning = {
      ...(effort !== undefined ? { effort } : {}),
      ...(summarize ? { summary: "auto" } : {}),
    };
  } else if (profile?.kind === "budget") {
    const budget = encodeThinkingBudget(
      profile,
      effort!,
      Math.min(request.maxTokens ?? Infinity, options.defaultMaxTokens ?? 32768),
      reject,
    );
    payload.thinking =
      budget === 0 ? { type: "disabled" } : { type: "enabled", budget_tokens: budget };
  } else if (effort === "none") {
    payload.thinking = { type: "disabled" };
  } else {
    payload.output_config = { effort };
    if (profile?.kind === "effort" && profile.adaptive) payload.thinking = { type: "adaptive" };
  }
}
