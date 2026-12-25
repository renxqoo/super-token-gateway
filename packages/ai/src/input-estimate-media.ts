import { isPlainObject } from "./values/errors.ts";
import { isValidToolResultImageUrl } from "./protocol/request-openai-content.ts";
import { isUrlCitation } from "./protocol/response-citations.ts";
import type { TextInputControls } from "./provider/config.ts";

export type InlineImages = { count: number; encodedBytes: number };

const textBlockFields = new Set(["type", "text", "cache_control"]);
const assistantTextBlockFields = new Set([...textBlockFields, "annotations"]);
export const chatCacheControls = [
  { type: "ephemeral" },
  { type: "ephemeral", ttl: "5m" },
  { type: "ephemeral", ttl: "1h" },
] as const;

export const imagePartFields = new Set(["type", "image_url"]);
export const imageUrlFields = new Set(["url", "detail"]);
export const responseImageFields = new Set(["type", "image_url", "detail"]);
const imageDetails = new Set(["auto", "low", "high", "original"]);
const messageImageFields = new Set(["type", "source", "cache_control"]);
const imageSourceFields = new Set(["type", "media_type", "data"]);

export function hasOnlyFields(
  record: Record<string, unknown>,
  allowed: ReadonlySet<string>,
): boolean {
  for (const key in record) {
    if (!allowed.has(key)) return false;
  }
  return true;
}

export function isStringMetadata(value: unknown): boolean {
  if (!isPlainObject(value)) return false;
  for (const key in value) if (typeof value[key] !== "string") return false;
  return true;
}

export function isTextBlock(block: unknown, chatAssistant = false): boolean {
  if (!isPlainObject(block) || block.type !== "text" || typeof block.text !== "string")
    return false;
  return (
    hasOnlyFields(block, chatAssistant ? assistantTextBlockFields : textBlockFields) &&
    (block.annotations === undefined ||
      (Array.isArray(block.annotations) &&
        block.annotations.every(
          (item) => isUrlCitation(item) && Object.keys(item).length === 5,
        ))) &&
    (block.cache_control === undefined || isPlainObject(block.cache_control))
  );
}

export function matchesTextInputControl(
  value: unknown,
  control: NonNullable<TextInputControls[string]>,
): boolean {
  if (control === "boolean") return typeof value === "boolean";
  if (control === "nonnegative_integer")
    return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
  return control.some((allowed) => {
    if (allowed === null) return value === null;
    if (!isPlainObject(value)) return false;
    const fields = Object.keys(allowed);
    return (
      Object.keys(value).length === fields.length &&
      fields.every((key) => Object.hasOwn(value, key) && value[key] === allowed[key])
    );
  });
}

function countImage(images: InlineImages, bytes: number): boolean {
  if (bytes <= 0 || bytes % 4 !== 0) return false;
  images.count++;
  images.encodedBytes += bytes;
  return true;
}

export function countImageUrl(images: InlineImages, url: unknown, detail: unknown): boolean {
  if (detail !== undefined && (typeof detail !== "string" || !imageDetails.has(detail)))
    return false;
  if (typeof url !== "string" || !url.startsWith("data:image/") || !isValidToolResultImageUrl(url))
    return false;
  return countImage(images, url.length - url.indexOf(",") - 1);
}

function countImageData(images: InlineImages, mime: unknown, data: unknown): boolean {
  return (
    typeof mime === "string" &&
    /^image\/(?:png|jpeg|gif|webp)$/.test(mime) &&
    typeof data === "string" &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(data) &&
    countImage(images, data.length)
  );
}

export function countMessageImage(images: InlineImages | undefined, part: unknown): boolean {
  if (
    !images ||
    !isPlainObject(part) ||
    part.type !== "image" ||
    !hasOnlyFields(part, messageImageFields)
  )
    return false;
  const { source, cache_control } = part;
  return (
    (cache_control === undefined || matchesTextInputControl(cache_control, chatCacheControls)) &&
    isPlainObject(source) &&
    source.type === "base64" &&
    hasOnlyFields(source, imageSourceFields) &&
    countImageData(images, source.media_type, source.data)
  );
}

export function countGeminiImage(images: InlineImages | undefined, part: unknown): boolean {
  if (!images || !isPlainObject(part) || Object.keys(part).length !== 1) return false;
  const inline = part.inlineData ?? part.inline_data;
  if (!isPlainObject(inline) || Object.keys(inline).length !== 2) return false;
  return countImageData(images, inline.mimeType ?? inline.mime_type, inline.data);
}
