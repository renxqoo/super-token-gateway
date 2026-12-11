import { object, optionalObject, text } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { decodeInlineAudio } from "./request-audio.ts";
import type { ConversionMode, Part, ToolResultBlock } from "./request-policy.ts";
import {
  isOpenAITextHistoryPart,
  openAITextHistoryMetadata,
  validateTextHistoryMetadata,
} from "./request-text-history.ts";

export const isValidToolResultImageUrl = (url: string): boolean =>
  /^https?:\/\/[^\s/]+(?:[/?#][^\s]*)?$/i.test(url) ||
  /^data:image\/(?:png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url);

export function createOpenAIContentDecoder(
  source: Protocol,
  mode: ConversionMode,
  list: (value: unknown) => unknown[],
  onlyKeys: (value: Record<string, unknown>, allowed: readonly string[], path: string) => void,
  recordDrop: (field: string) => void,
  unsupported: (field: string) => never,
) {
  const openaiPart = (
    part: Record<string, unknown>,
    preserveImageDetail = false,
    role?: unknown,
  ): ToolResultBlock => {
    if (isOpenAITextHistoryPart(part.type)) {
      const responsesOutput = source === "responses" && part.type === "output_text";
      const validateMetadata = mode === "compat" || (responsesOutput && role === "assistant");
      const allowedKeys = ["type", "text"];
      if (validateMetadata) {
        allowedKeys.push(...openAITextHistoryMetadata);
      } else if (responsesOutput && Array.isArray(part.annotations) && !part.annotations.length) {
        allowedKeys.push("annotations");
      }
      onlyKeys(part, allowedKeys, "content");
      if (validateMetadata) {
        validateTextHistoryMetadata(
          part,
          openAITextHistoryMetadata,
          "content",
          mode,
          recordDrop,
          unsupported,
        );
      }
      if (typeof part.text !== "string") return unsupported("content.text");
      return { type: "text", text: part.text };
    }
    if (part.type === "image_url" || part.type === "input_image") {
      onlyKeys(part, ["type", "image_url", "detail"], "content");
      const image = optionalObject(part.image_url);
      onlyKeys(image, ["url", "detail"], "image_url");
      const url = text(image.url ?? part.image_url);
      const detail = image.detail || part.detail;
      const explicitDetail = detail === "low" || detail === "high";
      if (
        !url ||
        (image.detail && part.detail && image.detail !== part.detail) ||
        (detail && detail !== "auto" && !(preserveImageDetail && explicitDetail))
      )
        return unsupported("image detail/source");
      return {
        type: "image",
        url,
        mime: /^data:([^;]+)/.exec(url)?.[1] ?? "image/jpeg",
        ...(explicitDetail ? { detail } : {}),
      };
    }
    onlyKeys(part, ["type"], "content");
    return unsupported(`content type ${text(part.type)}`);
  };
  const openaiParts = (content: unknown, preserveImageDetail = false): ToolResultBlock[] => {
    if (content === null || content === undefined) return [];
    if (typeof content === "string") return [{ type: "text", text: content }];
    return list(content).map((entry) => openaiPart(object(entry), preserveImageDetail));
  };
  const openaiMessageParts = (content: unknown, role: unknown): Part[] => {
    if (role === "user" && Array.isArray(content)) {
      return content.map((entry): Part => {
        const part = object(entry);
        if (part.type !== "input_audio") return openaiPart(part);
        onlyKeys(part, ["type", "input_audio"], "content");
        const audio = optionalObject(part.input_audio);
        onlyKeys(audio, ["format", "data"], "content.input_audio");
        return decodeInlineAudio(audio.format, audio.data, "content.input_audio", unsupported);
      });
    }
    if (role !== "assistant" || !Array.isArray(content)) return openaiParts(content);
    const result: Part[] = [];
    for (const entry of content) {
      const part = object(entry);
      if (part.type === "refusal") {
        onlyKeys(part, ["type", "refusal"], "content");
        if (typeof part.refusal !== "string") return unsupported("content.refusal");
        result.push({ type: "refusal", text: part.refusal });
      } else {
        result.push(openaiPart(part, false, role));
      }
    }
    return result;
  };
  const toolResultContent = (output: unknown) => {
    if (!Array.isArray(output)) return { content: output };
    const blocks = openaiParts(output, true);
    if (blocks.some((part) => part.type === "image")) {
      for (const part of blocks) {
        if (part.type === "image" && !isValidToolResultImageUrl(part.url))
          unsupported("tool result image source");
      }
      return { blocks };
    }
    return { content: blocks.map((part) => (part.type === "text" ? part.text : "")).join("\n") };
  };
  return { openaiMessageParts, toolResultContent };
}
