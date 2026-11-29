import type { ProviderModelProfile, ReasoningProfile } from "@gateway/kernel";
import type { AdapterOverrides } from "@gateway/ledger";
import type { ResolvedProvider } from "./executor.ts";

const level = (values: string[]): ReasoningProfile => ({ kind: "level", values });
const standardLevels = level(["low", "medium", "high"]);
const minimalLevels = level(["minimal", "low", "medium", "high"]);
const extendedLevels = level(["low", "medium", "high", "xhigh"]);
const geminiReasoning = new Map<string, ReasoningProfile>([
  ["gemini-3-pro-preview", level(["low", "high"])],
  ["gemini-3-flash-preview", minimalLevels],
  ["gemini-3.1-pro-preview", standardLevels],
  ["gemini-3.1-flash-lite", minimalLevels],
  ["gemini-3.5-flash", minimalLevels],
  ["gemini-3.5-flash-lite", minimalLevels],
  ["gemini-3.6-flash", minimalLevels],
  ["gemini-3.7-flash", standardLevels],
  ["gemini-3.8-flash", standardLevels],
  ["gemini-4-carbon", standardLevels],
  ["gemini-4-argon", standardLevels],
  ["gemini-4-neon", extendedLevels],
  ["gemini-4-hydrogen", extendedLevels],
  ["gemini-2.5-flash", { kind: "budget", minimum: 1, can_disable: true }],
  ["gemini-2.5-flash-lite", { kind: "budget", minimum: 512, can_disable: true }],
  ["gemini-2.5-pro", { kind: "budget", minimum: 128, can_disable: false }],
]);

const openaiReasoning = new Map<string, ReasoningProfile>([
  ["gpt-5.2", { kind: "effort", values: ["none", "low", "medium", "high", "xhigh"] }],
  ["o3", { kind: "effort", values: ["low", "medium", "high"] }],
  ["gpt-4.1", { kind: "unsupported" }],
]);
const openaiSnapshots = new Map([
  ["gpt-5.2-2025-12-11", "gpt-5.2"],
  ["o3-2025-04-16", "o3"],
  ["gpt-4.1-2025-04-14", "gpt-4.1"],
]);

const claude46: ReasoningProfile = {
  kind: "effort",
  adaptive: true,
  values: ["none", "low", "medium", "high", "max"],
};
const claudeReasoning = new Map<string, ReasoningProfile>([
  ["claude-sonnet-4-6", claude46],
  ["claude-opus-4-6", claude46],
  ["claude-opus-5-5", { kind: "effort", values: ["low", "medium", "high", "xhigh", "max"] }],
]);

const samplingNeedsNoReasoning = {
  blocked_parameters: ["temperature", "top_p", "logprobs", "top_logprobs"],
};
const gpt52Conditional: ProviderModelProfile["conditional_parameters"] = {
  chat: [
    {
      path: "reasoning_effort",
      values: ["low", "medium", "high", "xhigh"],
      policy: samplingNeedsNoReasoning,
    },
  ],
  responses: [
    {
      path: "reasoning.effort",
      values: ["low", "medium", "high", "xhigh"],
      policy: samplingNeedsNoReasoning,
    },
  ],
};
const opus55Parameters: ProviderModelProfile["parameters"] = {
  messages: {
    blocked_parameters: ["temperature", "top_p", "top_k"],
    parameter_values: { "tool_choice.type": ["auto", "none"], "thinking.type": ["adaptive"] },
  },
};

const thinkingBudgetPaths = ["generationConfig", "generation_config"].flatMap((generation) =>
  ["thinkingConfig", "thinking_config"].flatMap((thinking) =>
    ["thinkingBudget", "thinking_budget"].map((budget) => `${generation}.${thinking}.${budget}`),
  ),
);

function geminiBudgetParameters(maximum: number) {
  return {
    gemini: {
      parameter_ranges: Object.fromEntries(thinkingBudgetPaths.map((path) => [path, { maximum }])),
    },
  } satisfies NonNullable<ProviderModelProfile["parameters"]>;
}

const gemini4Parameters = { gemini: { blocked_parameters: thinkingBudgetPaths } };
const geminiFlashBudget = geminiBudgetParameters(24576);
const geminiProBudget = geminiBudgetParameters(32768);
const geminiBudgetLimits = new Map([
  ["gemini-2.5-flash", geminiFlashBudget],
  ["gemini-2.5-flash-lite", geminiFlashBudget],
  ["gemini-2.5-pro", geminiProBudget],
]);

function builtinProfile(
  provider: ResolvedProvider,
  model: string,
): ProviderModelProfile | undefined {
  if (provider.config.base_dialect === "gemini") {
    const name = model.replace(/^models\//, "");
    const reasoning = geminiReasoning.get(name);
    if (!reasoning) return undefined;
    const parameters = name.startsWith("gemini-4-")
      ? gemini4Parameters
      : geminiBudgetLimits.get(name);
    return { reasoning, ...(parameters ? { parameters } : {}) };
  }
  if (provider.source !== "builtin" && !provider.plugin.builtin) return undefined;
  if (provider.name === "openai") {
    const name = openaiSnapshots.get(model) ?? model;
    const reasoning = openaiReasoning.get(name);
    return reasoning
      ? { reasoning, ...(name === "gpt-5.2" ? { conditional_parameters: gpt52Conditional } : {}) }
      : undefined;
  }
  if (provider.name === "anthropic") {
    const reasoning = claudeReasoning.get(model);
    return reasoning
      ? { reasoning, ...(model === "claude-opus-5-5" ? { parameters: opus55Parameters } : {}) }
      : undefined;
  }
  return undefined;
}

export function resolveModelProfile(
  provider: ResolvedProvider,
  model: string,
  channel?: AdapterOverrides,
  route?: AdapterOverrides,
): ProviderModelProfile | undefined {
  const declared = provider.kind === "DECLARATIVE" ? provider.config.model_profiles : undefined;
  const exact =
    declared && model !== "*" && Object.hasOwn(declared, model) ? declared[model] : undefined;
  const fallback = declared?.["*"];
  const channelProfile = channel?.model_profile;
  const routeProfile = route?.model_profile;
  const builtin = builtinProfile(provider, model);
  const reasoning =
    routeProfile?.reasoning ??
    channelProfile?.reasoning ??
    exact?.reasoning ??
    fallback?.reasoning ??
    builtin?.reasoning;
  const profiles = [builtin, fallback, exact, channelProfile, routeProfile];
  const parameters = profiles
    .map((profile) => profile?.parameters)
    .filter((policy) => policy !== undefined);
  const conditional = profiles
    .map((profile) => profile?.conditional_parameters)
    .filter((rules) => rules !== undefined);
  if (!reasoning && parameters.length === 0 && conditional.length === 0) return undefined;
  return {
    ...(reasoning ? { reasoning } : {}),
    ...(parameters.length ? { parameters: Object.assign({}, ...parameters) } : {}),
    ...(conditional.length ? { conditional_parameters: Object.assign({}, ...conditional) } : {}),
  };
}
