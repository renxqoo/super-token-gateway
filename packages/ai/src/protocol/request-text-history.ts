import { isPlainObject, optionalObject } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { ConversionMode } from "./request-policy.ts";
import { isUrlCitation } from "./response-citations.ts";

export const openAITextHistoryMetadata = ["annotations", "logprobs"] as const;
export const anthropicTextHistoryMetadata = ["citations"] as const;

export function isOpenAITextHistoryPart(type: unknown): boolean {
  return type === "text" || type === "input_text" || type === "output_text";
}

export function textPartHistoryMetadata(protocol: Protocol, type: unknown): readonly string[] {
  if (protocol === "messages" && type === "text") return anthropicTextHistoryMetadata;
  if ((protocol === "chat" || protocol === "responses") && isOpenAITextHistoryPart(type))
    return openAITextHistoryMetadata;
  return [];
}

function isMetadataList(value: unknown): boolean {
  return value === null || (Array.isArray(value) && value.every(isPlainObject));
}

function isChatLogprobs(value: unknown): boolean {
  return (
    isPlainObject(value) &&
    Object.keys(value).length > 0 &&
    Object.entries(value).every(
      ([key, entries]) => (key === "content" || key === "refusal") && isMetadataList(entries),
    )
  );
}

export function validateTextHistoryMetadata(
  part: Record<string, unknown>,
  fields: readonly string[],
  parent: "content" | "message",
  mode: ConversionMode,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
): void {
  for (const field of fields) {
    const value = part[field];
    if (value === undefined) continue;
    const path = `${parent}.${field}`;
    if (mode === "compat") {
      if (
        !isMetadataList(value) &&
        !(parent === "message" && field === "logprobs" && isChatLogprobs(value))
      )
        unsupported(path);
      recordDrop(path);
    } else {
      if (field === "citations" || (field === "logprobs" && parent === "message"))
        unsupported(path);
      if (
        !Array.isArray(value) ||
        (field === "annotations" &&
          !value.every((raw) => {
            if (parent === "content") return isUrlCitation(raw);
            const annotation = optionalObject(raw);
            return isUrlCitation({
              ...optionalObject(annotation.url_citation),
              type: annotation.type,
            });
          }))
      )
        unsupported(path);
    }
  }
}
