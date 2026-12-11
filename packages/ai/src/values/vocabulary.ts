export type UsageDialect = "openai" | "anthropic" | "gemini" | "custom";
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

export const dimensions = [
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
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
export type Usage = Partial<Record<Dimension | "reasoning_tokens", string>>;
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
