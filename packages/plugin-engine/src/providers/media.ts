import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Operation, Usage, UsageDialect } from "@gateway/kernel";
import { extractStreamUsage } from "@gateway/protocol";
import type { SSEEvent } from "@gateway/protocol";
import { getAtPath, matchesMediaStreamTerminal, mergeUsageWithAliases } from "./executor.ts";
import type { MergedProviderOverrides } from "./request.ts";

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
    throw new GatewayError(502, "invalid_upstream_usage", "Provider repeated an image result");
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
    observe(event: SSEEvent, body?: Record<string, unknown>) {
      const imageResult = Boolean(
        body && imageStream && (event.event === imageEvent || body.type === imageEvent),
      );
      if (body) {
        const priorOutput = usage?.output_tokens;
        const messageStart =
          operation === "messages" &&
          (body.type === "message_start" || event.event === "message_start");
        if (usageDialect !== "custom") {
          usage =
            extractStreamUsage(body, operation, usageDialect, usage, usage_cache_partition).usage ??
            usage;
        }
        usage = mergeUsageWithAliases(usage, body, overrides.usage_aliases);
        if (messageStart && usage) {
          delete usage.output_tokens;
          delete usage.reasoning_tokens;
        }
        if (
          priorOutput !== undefined &&
          usage?.output_tokens !== undefined &&
          BigInt(usage.output_tokens) < BigInt(priorOutput)
        )
          throw new GatewayError(
            502,
            "usage_alias_conflict",
            "Provider cumulative output usage regressed",
          );
        if (imageResult) {
          deliveredImages ??= new Set();
          recordImageArtifact(deliveredImages, image?.parts ? getAtPath(body, image.parts) : body);
        }
      }
      const completed = terminal
        ? matchesMediaStreamTerminal(terminal, event.event, body)
        : terminalByType(event.event) || terminalByType(body?.type);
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
