import { ModelError, optionalObject } from "../values/errors.ts";
import {
  isAudioResponse,
  type Operation,
  type Usage,
  type UsageDialect,
} from "../values/vocabulary.ts";
import { createOpenAIStreamTotals } from "../protocol/stream-openai-totals.ts";
import { extractStreamUsage, openAIStreamUsageTotal } from "../protocol/usage.ts";
import type { SSEEvent } from "../protocol/sse.ts";
import { getAtPath, matchesMediaStreamTerminal, mergeUsageWithAliases } from "./declarative.ts";
import type { MergedProviderOverrides } from "./request-config.ts";

const mediaCompletionEvents: Partial<Record<Operation, string>> = {
  images: "image_generation.completed",
  image_edits: "image_edit.completed",
  speech: "speech.audio.done",
  transcription: "transcript.text.done",
};

function imageArtifact(value: unknown): string | undefined {
  if (typeof value === "string" && URL.canParse(value)) {
    const parsed = new URL(value);
    if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
    return undefined;
  }
  const { b64_json, url } = optionalObject(value);
  if (
    typeof b64_json === "string" &&
    /^[A-Za-z0-9+/]+={0,2}$/.test(b64_json) &&
    b64_json.length % 4 === 0
  )
    return b64_json;
  if (typeof url !== "string" || !URL.canParse(url)) return;
  const parsed = new URL(url);
  if (parsed.protocol === "https:" || parsed.protocol === "http:") return parsed.href;
}

function recordImageArtifact(artifacts: Set<string>, value: unknown): void {
  const artifact = imageArtifact(value);
  if (!artifact) return;
  const digest = new Bun.CryptoHasher("sha256").update(artifact).digest("hex");
  if (artifacts.has(digest)) {
    throw new ModelError(502, "invalid_upstream_usage", "Provider repeated an image result");
  }
  artifacts.add(digest);
}

export function countImageArtifacts(data: unknown): number | undefined {
  const images = Array.isArray(data) ? data : optionalObject(data).image_urls;
  if (!Array.isArray(images)) return undefined;
  const artifacts = new Set<string>();
  for (const image of images) recordImageArtifact(artifacts, image);
  return artifacts.size;
}

function present(value: unknown): boolean {
  return typeof value === "string" && value.trim().length > 0;
}

function hasVector(value: unknown): boolean {
  return Array.isArray(value) ? value.length > 0 && value.every(Number.isFinite) : present(value);
}

export function hasProviderResult(
  operation: Operation,
  response: Record<string, unknown> | Uint8Array,
  contentType = "",
): boolean {
  if (response instanceof Uint8Array) {
    if (!response.byteLength) return false;
    const mime = contentType.split(";", 1)[0]!.trim().toLowerCase();
    if (mime === "text/html" || mime === "application/xhtml+xml") return false;
    switch (operation) {
      case "speech":
      case "music":
        return isAudioResponse(operation, mime);
      case "images":
      case "image_edits":
        return mime.startsWith("image/") || mime === "application/octet-stream";
      case "transcription":
      case "translation":
        return (
          (mime.startsWith("text/") ||
            mime === "application/x-subrip" ||
            mime === "application/octet-stream") &&
          present(new TextDecoder().decode(response))
        );
      case "embeddings":
      case "moderations":
      case "rerank":
      case "files":
      case "batches":
        return false;
      default:
        return true;
    }
  }
  const { data, results } = response;
  switch (operation) {
    case "speech":
    case "music":
      return present(optionalObject(data).audio ?? response.audio);
    case "transcription":
    case "translation":
      return present(response.text);
    case "files":
    case "batches":
      return present(response.id);
    case "moderations":
      return (
        Array.isArray(results) &&
        results.some((entry) => typeof optionalObject(entry).flagged === "boolean")
      );
    case "rerank":
      return Array.isArray(results) || Array.isArray(data);
    case "embeddings": {
      const vectors = data ?? response.embeddings;
      return (
        hasVector(optionalObject(response.embedding).values) ||
        (Array.isArray(vectors) &&
          vectors.some((entry) => {
            const item = optionalObject(entry);
            return hasVector(item.embedding ?? item.values ?? entry);
          }))
      );
    }
    default:
      return true;
  }
}

export function createProviderMediaStream(
  operation: Operation,
  usageDialect: UsageDialect,
  overrides: MergedProviderOverrides,
) {
  const {
    media_stream_terminal: terminal,
    media_stream_image: image,
    usage_cache_partition,
  } = overrides;
  const completion = mediaCompletionEvents[operation];
  const imageEvent = image?.event ?? completion;
  const terminalByType = (type: unknown) =>
    typeof type === "string" && (type === "done" || type === "completed" || type === completion);
  const imageStream = operation === "images" || operation === "image_edits";
  const transcription = operation === "transcription" || operation === "translation";
  let hasOutput = false;
  let deliveredImages: Set<string> | undefined;
  const totals =
    operation === "completions" && usageDialect === "openai"
      ? createOpenAIStreamTotals()
      : undefined;
  let usage: Usage | undefined;
  return {
    observe(event: SSEEvent, body: Record<string, unknown> | undefined) {
      let businessOutput = false;
      const imageResult = Boolean(
        body && imageStream && (event.event === imageEvent || body.type === imageEvent),
      );
      const completed = terminal
        ? matchesMediaStreamTerminal(terminal, event.event, body)
        : terminalByType(event.event) || terminalByType(body?.type);
      if (body) {
        const priorOutput = usage?.output_tokens;
        if (usageDialect !== "custom")
          usage =
            extractStreamUsage(body, operation, usageDialect, usage, usage_cache_partition).usage ??
            usage;
        usage = mergeUsageWithAliases(usage, body, overrides.usage_aliases);
        if (totals) {
          const fresh = extractStreamUsage(
            body,
            operation,
            usageDialect,
            undefined,
            usage_cache_partition,
          ).usage;
          const aliases = mergeUsageWithAliases(undefined, body, overrides.usage_aliases);
          totals.observe(
            usage ?? {},
            openAIStreamUsageTotal(body, operation),
            true,
            false,
            fresh,
            aliases,
          );
        } else if (
          priorOutput !== undefined &&
          usage?.output_tokens !== undefined &&
          BigInt(usage.output_tokens) < BigInt(priorOutput)
        )
          throw new ModelError(
            502,
            "usage_alias_conflict",
            "Provider cumulative output usage regressed",
          );
        if (operation === "speech" || operation === "music")
          businessOutput = hasProviderResult(operation, body);
        if (transcription)
          businessOutput =
            present(body.text) ||
            ((body.type === "transcript.text.delta" || event.event === "transcript.text.delta") &&
              present(body.delta));
        if (imageResult) {
          deliveredImages ??= new Set();
          const before = deliveredImages.size;
          recordImageArtifact(deliveredImages, image?.parts ? getAtPath(body, image.parts) : body);
          businessOutput = deliveredImages.size > before;
        }
      }
      hasOutput ||= businessOutput;
      return { completed, imageResult, businessOutput };
    },
    get usage() {
      return usage;
    },
    get missingOutput() {
      return (
        (imageStream || operation === "speech" || operation === "music" || transcription) &&
        !hasOutput
      );
    },
    get imageCount() {
      return deliveredImages?.size ?? (imageStream && image ? 0 : undefined);
    },
  };
}
