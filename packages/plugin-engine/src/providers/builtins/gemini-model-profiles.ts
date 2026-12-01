import type { ProviderModelProfile, ReasoningProfile } from "@gateway/kernel";

const level = (values: string[]): ReasoningProfile => ({ kind: "level", values });
const standardLevels = level(["low", "medium", "high"]);
const minimalLevels = level(["minimal", "low", "medium", "high"]);
const extendedLevels = level(["low", "medium", "high", "xhigh"]);
const budget = (minimum: number, can_disable: boolean): ReasoningProfile => ({
  kind: "budget",
  minimum,
  can_disable,
  budgets: { low: 1024, medium: 2048, high: 4096 },
});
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
  ["gemini-2.5-flash", budget(1, true)],
  ["gemini-2.5-flash-lite", budget(512, true)],
  ["gemini-2.5-pro", budget(128, false)],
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

function geminiModelProfile(name: string, reasoning: ReasoningProfile): ProviderModelProfile {
  const parameters = name.startsWith("gemini-4-")
    ? gemini4Parameters
    : geminiBudgetLimits.get(name);
  return { reasoning, ...(parameters ? { parameters } : {}) };
}

export const geminiModelProfiles = Object.fromEntries(
  [...geminiReasoning].flatMap(([name, reasoning]) => {
    const profile = geminiModelProfile(name, reasoning);
    return [
      [name, profile],
      [`models/${name}`, profile],
    ];
  }),
);
