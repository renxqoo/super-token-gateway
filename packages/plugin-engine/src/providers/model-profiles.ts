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

function geminiModelProfile(model: string): ProviderModelProfile | undefined {
  const name = model.replace(/^models\//, "");
  const reasoning = geminiReasoning.get(name);
  if (!reasoning) return undefined;
  const parameters = name.startsWith("gemini-4-")
    ? gemini4Parameters
    : geminiBudgetLimits.get(name);
  return { reasoning, ...(parameters ? { parameters } : {}) };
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
  const builtin = provider.config.base_dialect === "gemini" ? geminiModelProfile(model) : undefined;
  if (!fallback && !channelProfile && !routeProfile && !(exact && builtin)) {
    const profile = exact ?? builtin;
    return profile?.reasoning || profile?.parameters || profile?.conditional_parameters
      ? profile
      : undefined;
  }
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
