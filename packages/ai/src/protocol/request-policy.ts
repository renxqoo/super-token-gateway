import type { ReasoningProfile } from "../provider/config.ts";
import type { AudioInputFormat, Protocol } from "../values/vocabulary.ts";
import type { AudioInputPart } from "./request-audio.ts";
import type { GeminiThinkingConfig } from "./request-reasoning.ts";
import type { ResponsesToolBindings } from "./responses-tools.ts";

export type ConversionMode = "strict" | "compat";
export type ThinkingDisplay = "summarized" | "omitted";

const chatMessageFields = [
  "role",
  "content",
  "tool_calls",
  "tool_call_id",
  "name",
  "reasoning_content",
];
const chatAssistantMessageFields = [...chatMessageFields, "refusal", "annotations", "logprobs"];

export function isChatReasoningField(field: string | undefined): field is string {
  return (
    !!field &&
    !field.includes(".") &&
    (field === "reasoning_content" || !chatAssistantMessageFields.includes(field))
  );
}

const messagesFields = ["role", "content"];
const geminiFields = ["role", "parts"];
const responsesMessageFields = ["type", "id", "role", "content", "status"];
const responsesAssistantMessageFields = [...responsesMessageFields, "phase"];

const messageProtocolFields = new Set([
  ...chatAssistantMessageFields,
  "__proto__",
  "arguments",
  "audio",
  "audio_url",
  "cache_control",
  "cachedContent",
  "cached_content",
  "call_id",
  "citations",
  "constructor",
  "container",
  "context_management",
  "conversation",
  "encrypted_content",
  "file",
  "file_data",
  "fileData",
  "function_call",
  "function_response",
  "functionCall",
  "functionResponse",
  "image_url",
  "inline_data",
  "inlineData",
  "input_audio",
  "input_file",
  "input_image",
  "is_error",
  "max_completion_tokens",
  "max_output_tokens",
  "max_tokens",
  "maxOutputTokens",
  "output",
  "parts",
  "phase",
  "prefix",
  "previous_response_id",
  "prompt",
  "prompt_cache_breakpoint",
  "prototype",
  "provider_specific_fields",
  "reasoning",
  "reasoning_details",
  "reasoning_items",
  "recipient",
  "service_tier",
  "serviceTier",
  "signature",
  "summary",
  "thinking",
  "thinking_blocks",
  "thought",
  "thought_signature",
  "thoughtSignature",
  "tool_use_id",
  "type",
]);

export function messageEnvelopeFields(
  source: Protocol,
  message: Record<string, unknown>,
): readonly string[] | undefined {
  switch (source) {
    case "chat":
      return message.role === "assistant" ? chatAssistantMessageFields : chatMessageFields;
    case "messages":
      return messagesFields;
    case "gemini":
      return geminiFields;
    case "responses":
      if (!message.type || message.type === "message")
        return message.role === "assistant"
          ? responsesAssistantMessageFields
          : responsesMessageFields;
  }
}

export function isMessageExtension(field: string, allowed: readonly string[]): boolean {
  return !allowed.includes(field) && !messageProtocolFields.has(field);
}

export function messageFieldValidator(
  mode: ConversionMode,
  recordDrop: (field: string, metricField?: string) => void,
  unsupported: (field: string) => never,
): (message: Record<string, unknown>, allowed: readonly string[], path: string) => void {
  const reported = new Set<string>();
  return (message, allowed, path) => {
    for (const field of Object.keys(message)) {
      if (allowed.includes(field)) continue;
      if (mode === "strict" || !isMessageExtension(field, allowed)) {
        unsupported(`${path}.${field}`);
      }
      const fallback = `${path}.*`;
      const qualified = `${path}.${field}`;
      if (
        !/^[A-Za-z_][A-Za-z0-9_-]{0,63}$/.test(field) ||
        (reported.size >= 16 && !reported.has(qualified))
      ) {
        recordDrop(fallback, fallback);
        continue;
      }
      reported.add(qualified);
      recordDrop(qualified, fallback);
    }
  };
}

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
    "context_management",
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

export function isKnownRequestParameter(field: string, extraFields?: readonly string[]): boolean {
  return (
    Boolean(extraFields?.includes(field)) ||
    Object.values(requestFields).some((fields) => fields.has(field)) ||
    Object.values(COMPAT_DROP_TOP_LEVEL).some((fields) => fields.has(field))
  );
}

export type DecodeRequestOptions = {
  diagnosticField?: string;
  thinkingWithEffort?: { prefixReasoningHistory: boolean };
  mode?: ConversionMode;
  onFieldDropped?: (field: string, metricField?: string) => void;
  onFieldRejected?: (field: string) => void;
};

export type EncodeRequestOptions = {
  mode?: ConversionMode;
  onFieldDropped?: (field: string, metricField?: string) => void;
  onFieldRejected?: (field: string) => void;
  droppedFields?: string[];
  defaultMaxTokens?: number;
  audioInputFormats?: readonly AudioInputFormat[];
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
  | AudioInputPart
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
  prefixReasoningHistory?: true;
  responsesToolBindings?: ResponsesToolBindings;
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
