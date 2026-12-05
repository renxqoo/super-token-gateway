import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Operation, Usage, UsageDialect } from "@gateway/kernel";
import {
  createGeminiStreamMeter,
  extractStreamUsage,
  hasConversationCompletion,
  isConversationTrailer,
  createOpenAIStreamTotals,
  openAIStreamUsageTotal,
  retainInputEvidence,
  usageTotalConflict,
  usageTotalConflicts,
} from "@gateway/protocol";
import type { SSEEvent } from "@gateway/protocol";
import {
  getAtPath,
  matchesMediaStreamTerminal,
  mergeUsageSources,
  mergeUsageWithAliases,
} from "./executor.ts";
import { isConversationalOperation, type MergedProviderOverrides } from "./request.ts";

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
  const conversation = isConversationalOperation(operation) ? operation : undefined;
  const openAITotals =
    usageDialect === "openai" && conversation ? createOpenAIStreamTotals() : undefined;
  const geminiMeter =
    usageDialect === "gemini" && conversation
      ? createGeminiStreamMeter(conversation, usage_cache_partition)
      : undefined;
  let finishedContent = false;
  let finalOutput = false;
  const validateUsage = (observed: Usage | undefined, requireEquality = true) => {
    if (geminiMeter) return geminiMeter.validateUsage(observed);
    if (usageTotalConflicts(observed, openAITotals?.total, requireEquality))
      throw usageTotalConflict(usageDialect);
  };
  return {
    observe(
      event: SSEEvent,
      body: Record<string, unknown> | undefined,
      output: { chunks: number; addition: "output" | "reasoning" | undefined },
    ) {
      const imageResult = Boolean(
        body && imageStream && (event.event === imageEvent || body.type === imageEvent),
      );
      const type = body?.type ?? event.event;
      const responses = operation === "responses";
      const responseCompleted =
        responses && (type === "response.completed" || type === "response.incomplete");
      const nativeCompletion =
        (operation === "messages" && type === "message_stop") ||
        (operation === "gemini" && !!body && hasConversationCompletion("gemini", body));
      const completed =
        responseCompleted ||
        (terminal
          ? matchesMediaStreamTerminal(terminal, event.event, body)
          : nativeCompletion ||
            ((!conversation || conversation === "chat") &&
              (terminalByType(event.event) || terminalByType(body?.type))));
      if (body) {
        const priorOutput = usage?.output_tokens;
        const messageStart =
          operation === "messages" &&
          (body.type === "message_start" || event.event === "message_start");
        if (conversation) {
          const typed = typeof body.type === "string" ? body : { ...body, type: event.event };
          const ended = hasConversationCompletion(conversation, typed);
          const trailer = isConversationTrailer(conversation, typed, usageDialect);
          if (finishedContent && !ended && !trailer && !completed)
            throw new GatewayError(
              502,
              "unexpected_trailing_event",
              "Provider sent data after completed output",
            );
          const finalFrame = ended || completed || (finishedContent && trailer);
          finishedContent ||= ended || completed;
          const aliases = mergeUsageWithAliases(undefined, body, overrides.usage_aliases);
          const gemini = geminiMeter?.observe(body, {
            terminal: finalFrame,
            previous: usage,
            aliases,
            outputChunks: output.chunks,
            addition: output.addition,
            messageStart,
          });
          const native =
            (gemini
              ? gemini.usage
              : extractStreamUsage(
                  body,
                  operation,
                  usageDialect,
                  usage,
                  usage_cache_partition,
                  false,
                ).usage) ?? usage;
          const fresh =
            finalFrame && (!gemini || aliases)
              ? extractStreamUsage(body, operation, usageDialect, undefined, usage_cache_partition)
                  .usage
              : undefined;
          const reported =
            finalFrame && native && aliases ? retainInputEvidence(native, { ...native }) : native;
          if (finalFrame && reported && aliases) {
            for (const dim of ["input_tokens", "output_tokens", "cached_input_tokens"] as const) {
              if (aliases[dim] !== undefined && fresh?.[dim] === undefined) delete reported[dim];
            }
          }
          usage = mergeUsageSources(reported, aliases);
          if (gemini) {
            finalOutput =
              gemini.finalOutput ||
              (finalFrame && (finalOutput || aliases?.output_tokens !== undefined));
          } else if (finalFrame) {
            finalOutput ||= (fresh?.output_tokens ?? aliases?.output_tokens) !== undefined;
            if (openAITotals) {
              openAITotals.observe(
                usage ?? {},
                openAIStreamUsageTotal(body, operation),
                finalOutput,
                conversation === "chat" && ended && !completed,
                fresh,
                aliases,
              );
            }
            validateUsage(usage, finalOutput);
          }
        } else {
          if (usageDialect !== "custom")
            usage =
              extractStreamUsage(body, operation, usageDialect, usage, usage_cache_partition)
                .usage ?? usage;
          usage = mergeUsageWithAliases(usage, body, overrides.usage_aliases);
        }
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
      return { completed, imageResult };
    },
    get usage() {
      return geminiMeter ? geminiMeter.settlementUsage(usage) : usage;
    },
    get outputTokenFloor() {
      return geminiMeter?.outputTokenFloor;
    },
    validateUsage,
    get finalOutput() {
      return finalOutput;
    },
    get imageCount() {
      return deliveredImages?.size ?? (imageStream && image ? 0 : undefined);
    },
  };
}
