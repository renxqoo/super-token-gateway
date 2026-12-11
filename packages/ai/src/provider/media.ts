import { ModelError, optionalObject } from "../values/errors.ts";
import type { Operation, Usage, UsageDialect } from "../values/vocabulary.ts";
import { extractStreamUsage } from "../protocol/usage.ts";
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

export function countImageArtifacts(images: unknown[]): number {
  const artifacts = new Set<string>();
  for (const image of images) recordImageArtifact(artifacts, image);
  return artifacts.size;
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
  let deliveredImages: Set<string> | undefined;
  let usage: Usage | undefined;
  return {
    observe(event: SSEEvent, body: Record<string, unknown> | undefined) {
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
        if (
          priorOutput !== undefined &&
          usage?.output_tokens !== undefined &&
          BigInt(usage.output_tokens) < BigInt(priorOutput)
        )
          throw new ModelError(
            502,
            "usage_alias_conflict",
            "Provider cumulative output usage regressed",
          );
        if (imageResult) {
          deliveredImages ??= new Set();
          recordImageArtifact(deliveredImages, image?.parts ? getAtPath(body, image.parts) : body);
        }
      }
      return { completed, imageResult };
    },
    get usage() {
      return usage;
    },
    get imageCount() {
      return deliveredImages?.size ?? (imageStream && image ? 0 : undefined);
    },
  };
}
