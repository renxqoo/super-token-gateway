import { GatewayError, optionalObject, providerObject } from "@gateway/contracts";
import { evaluateErrorRules } from "@gateway/plugin-engine";
import {
  copyExact,
  observeChatContent,
  observePlaintext,
  observeToolPlaintext,
  stringifyExact,
  type PlaintextStats,
  parseProviderJson,
  type SSEEvent,
  type StreamTranslator,
} from "@gateway/protocol";
import { mergeStreamUsageAliases, type StreamAliasedUsage } from "../upstream-payload.ts";
import type { ReviewedOperation } from "../upstream-stream.ts";
import type { AttemptResponse } from "./attempt-response.ts";

export function translateProviderFrame(
  { prepared, telemetry, describeFailure, upstreamStatus }: AttemptResponse,
  translator: StreamTranslator,
  event: SSEEvent,
  previous: StreamAliasedUsage | undefined,
) {
  const { error_rules, usage_aliases } = prepared.mergedOverrides;
  if ((!error_rules.length && !usage_aliases.length) || !event.data || event.data === "[DONE]") {
    return {
      frame: translator.consume(
        event,
        telemetry.waitingForRoutingContent,
        undefined,
        previous?.finalOutputUsage === true,
      ),
      aliases: previous,
    };
  }
  const providerBody = providerObject(parseProviderJson(event.data));
  const error = evaluateErrorRules(upstreamStatus, providerBody, error_rules);
  if (error) {
    telemetry.recordAttemptFailure(
      "upstream_stream_error",
      error.retry_kind,
      describeFailure?.(providerBody),
    );
    throw new GatewayError(
      error.http_status ?? (error.retry_kind === "rate_limit" ? 429 : 502),
      "upstream_stream_error",
      error.message ?? "Upstream stream error",
    );
  }
  const reportChatOutputSample = translator.source === "chat" && usage_aliases.length > 0;
  const frame = translator.consume(
    event,
    telemetry.waitingForRoutingContent,
    usage_aliases.length > 0 ? copyExact(providerBody, { ...providerBody }) : providerBody,
    false,
    reportChatOutputSample,
  );
  return {
    frame,
    aliases:
      usage_aliases.length > 0
        ? mergeStreamUsageAliases(
            previous,
            providerBody,
            usage_aliases,
            frame,
            frame.finalOutputUsageFrame ? translator.usage?.output_tokens : undefined,
            reportChatOutputSample ? { nativeOutput: frame.chatOutputSample } : undefined,
          )
        : previous,
  };
}

export function observeClientChunkPlaintext(
  stats: PlaintextStats,
  protocol: ReviewedOperation,
  chunk: Record<string, unknown>,
): boolean {
  const initialChunks = stats.chunks;
  if (protocol === "completions") {
    if (!Array.isArray(chunk.choices)) return false;
    for (const choice of chunk.choices) {
      const { text } = optionalObject(choice);
      if (typeof text === "string") observePlaintext(stats, text);
    }
    return stats.chunks !== initialChunks;
  }
  if (protocol === "chat") {
    if (!Array.isArray(chunk.choices)) return false;
    let audio = false;
    for (const rawChoice of chunk.choices) {
      const delta = optionalObject(optionalObject(rawChoice).delta);
      observeChatContent(stats, delta.content);
      if (typeof delta.refusal === "string") observePlaintext(stats, delta.refusal);
      if (typeof delta.reasoning_content === "string")
        observePlaintext(stats, delta.reasoning_content);
      else if (typeof delta.reasoning === "string") observePlaintext(stats, delta.reasoning);
      observeToolPlaintext(stats, optionalObject(delta.function_call), 0, 0);
      if (Array.isArray(delta.tool_calls)) {
        for (const rawCall of delta.tool_calls) {
          observeToolPlaintext(stats, optionalObject(optionalObject(rawCall).function), 0, 0);
        }
      }
      audio ||= Boolean(delta.audio);
    }
    return audio || stats.chunks !== initialChunks;
  }
  if (protocol === "responses") {
    const type = typeof chunk.type === "string" ? chunk.type : "";
    if (
      type === "response.output_text.delta" ||
      type === "response.refusal.delta" ||
      type === "response.reasoning_summary_text.delta" ||
      type === "response.reasoning_text.delta" ||
      type === "response.function_call_arguments.delta"
    ) {
      if (typeof chunk.delta === "string") observePlaintext(stats, chunk.delta);
    } else if (type === "response.output_item.added") {
      const item = optionalObject(chunk.item);
      if (item.type === "function_call" && typeof item.name === "string") {
        observePlaintext(stats, item.name);
      }
    }
    return stats.chunks !== initialChunks;
  }
  if (protocol === "messages") {
    const type = typeof chunk.type === "string" ? chunk.type : "";
    if (type === "content_block_start") {
      const block = optionalObject(chunk.content_block);
      if (typeof block.text === "string") observePlaintext(stats, block.text);
      if (typeof block.thinking === "string") observePlaintext(stats, block.thinking);
      if (block.type === "tool_use" && typeof block.name === "string") {
        observePlaintext(stats, block.name);
      }
    } else if (type === "content_block_delta") {
      const delta = optionalObject(chunk.delta);
      if (typeof delta.text === "string") observePlaintext(stats, delta.text);
      if (typeof delta.thinking === "string") observePlaintext(stats, delta.thinking);
      if (typeof delta.partial_json === "string") observePlaintext(stats, delta.partial_json);
    }
    return stats.chunks !== initialChunks;
  }
  if (Array.isArray(chunk.candidates)) {
    for (const rawCandidate of chunk.candidates) {
      const parts = optionalObject(optionalObject(rawCandidate).content).parts;
      if (!Array.isArray(parts)) continue;
      for (const rawPart of parts) {
        const part = optionalObject(rawPart);
        if (typeof part.text === "string") observePlaintext(stats, part.text);
        const fnCall = part.functionCall ?? part.function_call;
        if (fnCall && typeof fnCall === "object") {
          const call = optionalObject(fnCall);
          if (typeof call.name === "string") observePlaintext(stats, call.name);
          if (call.args !== undefined) observePlaintext(stats, stringifyExact(call.args));
        }
      }
    }
  }
  return stats.chunks !== initialChunks;
}
