import type { Operation } from "@gateway/ai/values";

export { isRejectedConsoleSession, postPlaygroundRequest } from "./playground-session.ts";

export const publicInferencePaths: Readonly<Record<Exclude<Operation, "gemini">, string>> = {
  chat: "/v1/chat/completions",
  responses: "/v1/responses",
  messages: "/v1/messages",
  embeddings: "/v1/embeddings",
  moderations: "/v1/moderations",
  completions: "/v1/completions",
  images: "/v1/images/generations",
  image_edits: "/v1/images/edits",
  speech: "/v1/audio/speech",
  transcription: "/v1/audio/transcriptions",
  translation: "/v1/audio/translations",
  music: "/v1/music/generations",
  rerank: "/v1/rerank",
  videos: "/v1/videos",
  files: "/v1/files",
  batches: "/v1/batches",
};

export const geminiModelRoutePrefixes = ["/v1beta/models/", "/v1/models/"] as const;

export const nativeApiKeyHeaders = {
  messages: "x-api-key",
  gemini: "x-goog-api-key",
} as const satisfies Partial<Record<Operation, string>>;

export function publicInferencePath(operation: Operation, model: string, stream: boolean): string {
  if (operation !== "gemini") return publicInferencePaths[operation];
  const action = stream ? "streamGenerateContent?alt=sse" : "generateContent";
  return `${geminiModelRoutePrefixes[0]}${encodeURIComponent(model)}:${action}`;
}

export function publicInferenceDisplayPath(operation: Operation): string {
  return operation === "gemini"
    ? `${geminiModelRoutePrefixes[0]}:model`
    : publicInferencePaths[operation];
}

export function publicApiKeyHeaders(operation: Operation, apiKey: string): Record<string, string> {
  return operation === "messages" || operation === "gemini"
    ? { [nativeApiKeyHeaders[operation]]: apiKey }
    : { authorization: `Bearer ${apiKey}` };
}

export function customerAsyncTaskResult(status: unknown, result: unknown): unknown {
  return status === "FAILED" || status === "CANCELLED" ? {} : (result ?? {});
}
