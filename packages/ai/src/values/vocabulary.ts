export type UsageDialect = "openai" | "anthropic" | "gemini" | "custom";
export type UsageCachePartition = { hit_field: string; miss_field?: string };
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
export type HostedToolDimension =
  "web_search_calls" | "code_interpreter_sessions" | "file_search_calls";

export function isConversationalOperation(op: Operation): op is Protocol {
  return op === "chat" || op === "responses" || op === "messages" || op === "gemini";
}
