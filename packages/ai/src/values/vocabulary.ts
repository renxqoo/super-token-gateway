export const usageDialects = ["openai", "anthropic", "gemini", "custom"] as const;
export type UsageDialect = (typeof usageDialects)[number];
export const wireDialects = [
  "openai_chat",
  "openai_responses",
  "anthropic_messages",
  "gemini",
  "passthrough",
] as const;
export type WireDialect = (typeof wireDialects)[number];
export const streamFramings = ["sse", "bedrock_eventstream"] as const;
export type StreamFraming = (typeof streamFramings)[number];
export type AuthSchemeConfig =
  | { scheme: "none" }
  | { scheme: "bearer" }
  | { scheme: "header"; header_name: string; prefix?: string }
  | { scheme: "query"; param_name: string }
  | { scheme: "azure_key"; default_api_version?: string }
  | { scheme: "aws_sigv4"; service: string }
  | { scheme: "gcp_vertex_oauth" }
  | {
      scheme: "hmac_sha256";
      signature_header: string;
      timestamp_header: string;
      key_id_header?: string;
      signature_prefix?: string;
      encoding?: "hex" | "base64";
    };
export const providerRetryKinds = [
  "retryable",
  "rate_limit",
  "auth_error",
  "quota_depleted",
  "model_unavailable",
  "client_error",
] as const;
export type ProviderRetryKind = (typeof providerRetryKinds)[number];
export const providerHealthScopes = ["route", "channel", "account"] as const;
export type ProviderHealthScope = (typeof providerHealthScopes)[number];
export const pricingAttributeKeys = [
  "size",
  "quality",
  "background",
  "style",
  "resolution",
  "mode",
  "aspect_ratio",
  "has_audio",
  "response_format",
  "voice",
  "reasoning_effort",
  "thinking_mode",
  "speed",
  "inference_geo",
] as const;
export type PricingAttributeKey = (typeof pricingAttributeKeys)[number];
export type UsageCachePartition = {
  hit_field: string;
  miss_field?: string | undefined;
  writes?:
    | {
        total_fields: string[];
        ttl_5m_field?: string | undefined;
        ttl_1h_field?: string | undefined;
      }
    | undefined;
};
export const protocols = ["chat", "responses", "messages", "gemini"] as const;
export const playgroundOperations = [
  ...protocols,
  "images",
  "videos",
  "speech",
  "music",
  "embeddings",
  "rerank",
] as const;
export type PlaygroundOperation = (typeof playgroundOperations)[number];
export type Protocol = (typeof protocols)[number];
export const audioInputProtocols = ["chat", "responses", "gemini"] as const;
export type AudioInputProtocol = (typeof audioInputProtocols)[number];
export const audioInputFormats = ["wav", "mp3"] as const;
export type AudioInputFormat = (typeof audioInputFormats)[number];
export const operations = [
  ...protocols,
  "embeddings",
  "images",
  "image_edits",
  "speech",
  "transcription",
  "translation",
  "files",
  "batches",
  "videos",
  "music",
  "rerank",
  "moderations",
  "completions",
] as const;
export type Operation = (typeof operations)[number];
export const binaryResponseOperations = ["speech", "music"] as const;
export type BinaryResponseOperation = (typeof binaryResponseOperations)[number];

export function isAudioResponse(operation: Operation, contentType: string): boolean {
  if (!binaryResponseOperations.some((candidate) => candidate === operation)) return false;
  const mime = contentType.split(";", 1)[0]!.trim().toLowerCase();
  return mime.startsWith("audio/") || mime === "application/octet-stream";
}

export const modelCapabilities = [
  "text",
  "image",
  "audio",
  "video",
  "music",
  "embedding",
  "rerank",
  "moderation",
  "files",
  "batches",
] as const;
export type ModelCapability = (typeof modelCapabilities)[number];

const operationCapabilities: Record<Operation, ModelCapability> = {
  chat: "text",
  responses: "text",
  messages: "text",
  gemini: "text",
  completions: "text",
  embeddings: "embedding",
  images: "image",
  image_edits: "image",
  speech: "audio",
  transcription: "audio",
  translation: "audio",
  files: "files",
  batches: "batches",
  videos: "video",
  music: "music",
  rerank: "rerank",
  moderations: "moderation",
};

export function capabilitiesForOperations(
  modelOperations: readonly Operation[],
): ModelCapability[] {
  const declared = new Set(modelOperations.map((operation) => operationCapabilities[operation]));
  return modelCapabilities.filter((capability) => declared.has(capability));
}

const operationSet = new Set<string>(operations);
const capabilitySet = new Set<string>(modelCapabilities);

export function normalizeModelCapabilities(raw: readonly string[] | null): string[] {
  if (!raw || raw.length === 0) return capabilitiesForOperations(["chat"]);
  const directCaps = raw.filter((item) => capabilitySet.has(item));
  const ops = raw.filter((item): item is Operation => operationSet.has(item));
  const derived = ops.length > 0 ? capabilitiesForOperations(ops) : [];
  const combined = new Set([...directCaps, ...derived]);
  return combined.size > 0 ? [...combined] : [...raw];
}

export const dimensions = [
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "cache_write_12h_tokens",
  "image_input_tokens",
  "image_output_tokens",
  "audio_input_tokens",
  "audio_output_tokens",
  "video_input_tokens",
  "requests",
  "images",
  "audio_ms",
  "music_ms",
  "video_ms",
  "audio_seconds",
  "video_seconds",
  "characters",
  "web_search_calls",
  "code_interpreter_sessions",
  "file_search_calls",
  "search_units",
  "pages",
] as const;
export type Dimension = (typeof dimensions)[number];
export const usageAliasTargets = [...dimensions, "reasoning_tokens"] as const;
export type UsageAliasTarget = (typeof usageAliasTargets)[number];
export type Usage = Partial<Record<UsageAliasTarget, string>>;
export type AttrValue = string | number | boolean;
export const hostedToolDimensions = [
  "web_search_calls",
  "code_interpreter_sessions",
  "file_search_calls",
] as const;
export type HostedToolDimension = (typeof hostedToolDimensions)[number];

export function isConversationalOperation(op: Operation): op is Protocol {
  return op === "chat" || op === "responses" || op === "messages" || op === "gemini";
}

export function isImageOperation(op: Operation): boolean {
  return op === "images" || op === "image_edits";
}

export function modalitiesForOperations(modelOperations: readonly Operation[]): {
  input: string[];
  output: string[];
} {
  const input: string[] = [];
  const output: string[] = [];
  const isConv = modelOperations.some(isConversationalOperation);
  if (
    isConv ||
    modelOperations.includes("completions") ||
    modelOperations.includes("embeddings") ||
    modelOperations.includes("rerank") ||
    modelOperations.includes("moderations")
  ) {
    input.push("text");
  }
  if (isConv || modelOperations.includes("completions")) {
    output.push("text");
  }
  if (isConv || modelOperations.includes("image_edits")) {
    input.push("image");
  }
  if (modelOperations.includes("images")) {
    if (!input.includes("text")) input.push("text");
    output.push("image");
  }
  if (modelOperations.includes("image_edits")) {
    if (!output.includes("image")) output.push("image");
  }
  if (modelOperations.includes("transcription") || modelOperations.includes("translation")) {
    input.push("audio");
    if (!output.includes("text")) output.push("text");
  }
  if (modelOperations.includes("speech") || modelOperations.includes("music")) {
    if (!input.includes("text")) input.push("text");
    output.push("audio");
  }
  if (modelOperations.includes("videos")) {
    if (!input.includes("text")) input.push("text");
    output.push("video");
  }
  return { input, output };
}

export type ParameterPolicy = {
  allowed_parameters?: string[] | undefined;
  blocked_parameters?: string[] | undefined;
  parameter_ranges?:
    Record<string, { minimum?: number | undefined; maximum?: number | undefined }> | undefined;
  parameter_values?: Record<string, string[]> | undefined;
};

type RequestParameterPolicy = Omit<ParameterPolicy, "parameter_values">;

export type RequestPolicy = RequestParameterPolicy & {
  conversion_mode?: "strict" | "compat" | undefined;
  upstream?: Partial<Record<Protocol, ParameterPolicy>> | undefined;
};
