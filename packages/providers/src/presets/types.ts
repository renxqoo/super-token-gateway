import type {
  BodyTransformRule,
  DeclarativeProviderConfig,
  ProviderModelProfile,
  ReasoningProfile,
} from "@gateway/ai";

export type ProviderCategory =
  "global_frontier" | "cloud_enterprise" | "china_frontier" | "inference_cloud" | "generic";

export type ProviderPresetDefinition = {
  readonly key: string;
  readonly display_name: string;
  readonly category: ProviderCategory;
  readonly version: string;
  readonly description: string;
  readonly default_base_url: string;
  readonly config: DeclarativeProviderConfig;
};

export type ProviderPreset = ProviderPresetDefinition & {
  readonly digest: string;
};

export const OPENAI_CHAT_ENDPOINTS: DeclarativeProviderConfig["endpoints"] = {
  chat: { path: "/v1/chat/completions" },
  embeddings: { path: "/v1/embeddings" },
  moderations: { path: "/v1/moderations" },
  completions: { path: "/v1/completions" },
  images: { path: "/v1/images/generations" },
  image_edits: { path: "/v1/images/edits" },
  speech: { path: "/v1/audio/speech" },
  transcription: { path: "/v1/audio/transcriptions" },
  translation: { path: "/v1/audio/translations" },
  files: { path: "/v1/files" },
  batches: { path: "/v1/batches" },
  default: { path: "/v1/chat/completions" },
};

export const OPENAI_STANDARD_ENDPOINTS: DeclarativeProviderConfig["endpoints"] = {
  ...OPENAI_CHAT_ENDPOINTS,
  responses: { path: "/v1/responses" },
  videos: { path: "/v1/videos" },
};

export const MAX_COMPLETION_TO_MAX_TOKENS_TRANSFORMS: BodyTransformRule[] = [
  { op: "rename", from: "max_completion_tokens", to: "max_tokens", overwrite: false },
  { op: "drop", path: "max_completion_tokens" },
];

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
    ["thinkingBudget", "thinking_budget"].map((field) => `${generation}.${thinking}.${field}`),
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

export const geminiModelProfiles: Record<string, ProviderModelProfile> = Object.fromEntries(
  [...geminiReasoning].flatMap(([name, reasoning]) => {
    const profile = geminiModelProfile(name, reasoning);
    return [
      [name, profile],
      [`models/${name}`, profile],
    ];
  }),
);
