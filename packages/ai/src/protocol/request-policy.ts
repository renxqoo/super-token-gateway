import type { ReasoningProfile } from "../provider/config.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { GeminiThinkingConfig } from "./request-reasoning.ts";

export type ConversionMode = "strict" | "compat";
export type ThinkingDisplay = "summarized" | "omitted";

export const DSH_PLUGIN_PACKAGES_FIELD = "dsh_plugin_packages";

export const requestFields: Record<Protocol, ReadonlySet<string>> = {
  chat: new Set([
    "model",
    "messages",
    "stream",
    "stream_options",
    "max_tokens",
    "max_completion_tokens",
    "temperature",
    "top_p",
    "stop",
    "tools",
    "tool_choice",
    "prompt_cache_key",
    "parallel_tool_calls",
    "response_format",
    "n",
    "store",
    "reasoning_effort",
  ]),
  responses: new Set([
    "model",
    "input",
    "instructions",
    "stream",
    "max_output_tokens",
    "temperature",
    "top_p",
    "tools",
    "tool_choice",
    "prompt_cache_key",
    "parallel_tool_calls",
    "text",
    "store",
    "reasoning",
  ]),
  messages: new Set([
    "model",
    "messages",
    "system",
    "stream",
    "max_tokens",
    "temperature",
    "top_p",
    "top_k",
    "stop_sequences",
    "tools",
    "tool_choice",
    "thinking",
    "output_config",
  ]),
  gemini: new Set([
    "model",
    "contents",
    "systemInstruction",
    "system_instruction",
    "generationConfig",
    "generation_config",
    "tools",
    "toolConfig",
    "tool_config",
    "stream",
  ]),
};

export const COMPAT_DROP_TOP_LEVEL: Record<Protocol, ReadonlySet<string>> = {
  chat: new Set([
    "metadata",
    "user",
    "session_id",
    "seed",
    "service_tier",
    "frequency_penalty",
    "presence_penalty",
    "logit_bias",
    "verbosity",
    "prompt_cache_retention",
    "safety_identifier",
    "top_k",
    "min_p",
    "repetition_penalty",
    "modalities",
    "audio",
    "web_search_options",
    "models",
    "route",
    "provider",
    "transforms",
    "usage",
    "cache",
    "tags",
    "plugins",
  ]),
  responses: new Set([
    "metadata",
    "user",
    "session_id",
    "service_tier",
    "truncation",
    "include",
    "max_tool_calls",
    "background",
    "prompt_cache_retention",
    "safety_identifier",
    "stream_options",
    "models",
    "route",
    "provider",
    "transforms",
    "usage",
    "cache",
    "tags",
    "plugins",
  ]),
  messages: new Set([
    "metadata",
    "service_tier",
    "cache_control",
    "inference_geo",
    "session_id",
    "models",
    "route",
    "provider",
    "transforms",
    "usage",
    "cache",
    "tags",
    "plugins",
  ]),
  gemini: new Set([
    "seed",
    "safetySettings",
    "safety_settings",
    "serviceTier",
    "service_tier",
    "labels",
    "session_id",
    "models",
    "route",
    "provider",
    "transforms",
    "usage",
    "cache",
    "tags",
    "plugins",
  ]),
};

export function isKnownRequestParameter(field: string): boolean {
  return (
    field === DSH_PLUGIN_PACKAGES_FIELD ||
    Object.values(requestFields).some((fields) => fields.has(field)) ||
    Object.values(COMPAT_DROP_TOP_LEVEL).some((fields) => fields.has(field))
  );
}

export type DecodeRequestOptions = {
  deepSeekMessages?: boolean;
  mode?: ConversionMode;
  onFieldDropped?: (field: string) => void;
  onFieldRejected?: (field: string) => void;
};

export type EncodeRequestOptions = {
  mode?: ConversionMode;
  onFieldDropped?: (field: string) => void;
  onFieldRejected?: (field: string) => void;
  droppedFields?: string[];
  defaultMaxTokens?: number;
  reasoningProfile?: ReasoningProfile;
  reasoningField?: string;
};

export type ToolResultBlock =
  | { type: "text"; text: string }
  | { type: "image"; url: string; mime: string; detail?: "low" | "high" };

type ToolResultContent =
  { content: unknown; blocks?: never } | { blocks: ToolResultBlock[]; content?: never };

export type Part =
  | ToolResultBlock
  | { type: "refusal"; text: string }
  | { type: "reasoning"; text: string; signature?: string }
  | { type: "call"; id: string; name: string; arguments: string }
  | ({ type: "result"; id: string; name: string } & ToolResultContent);

export interface Message {
  role: "system" | "developer" | "user" | "assistant";
  parts: Part[];
}

export interface Tool {
  name: string;
  description: string;
  schema: Record<string, unknown>;
  strict?: boolean;
  eagerInputStreaming?: boolean;
}

type OutputFormat =
  | { type: "json_object" }
  | {
      type: "json_schema";
      schema: Record<string, unknown>;
      name?: string;
      description?: string;
      strict?: boolean;
    };

export interface NormalRequest {
  deepSeekReasoningHistory?: true;
  messages: Message[];
  tools: Tool[];
  stream: boolean;
  maxTokens?: number;
  temperature?: number;
  topP?: number;
  topK?: number;
  stop?: string[];
  parallelToolCalls?: boolean;
  promptCacheKey?: string | null;
  reasoningEffort?: string;
  reasoningEffortField?: string;
  adaptiveThinking?: true;
  thinkingDisplay?: ThinkingDisplay;
  geminiThinking?: GeminiThinkingConfig;
  toolChoice?: "auto" | "none" | "required" | { name: string };
  outputFormat?: OutputFormat;
  droppedFields?: string[];
}
