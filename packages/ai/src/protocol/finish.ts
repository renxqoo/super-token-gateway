import { ModelError, optionalObject } from "../values/errors.ts";
import type { Protocol, UsageDialect } from "../values/vocabulary.ts";
type Finish = "stop" | "length" | "tool_calls" | "content_filter";
export function finishReason(protocol: Protocol, reason: unknown): Finish | undefined {
  if (reason === null || reason === undefined || reason === "") return undefined;
  const value = String(reason);
  if (protocol === "chat") {
    if (["stop", "length", "tool_calls", "content_filter"].includes(value)) return value as Finish;
    if (value === "function_call") return "tool_calls";
  }
  if (protocol === "responses") {
    if (value === "max_output_tokens") return "length";
    if (value === "content_filter") return "content_filter";
  }
  if (protocol === "messages") {
    if (["end_turn", "stop_sequence", "pause_turn"].includes(value)) return "stop";
    if (["max_tokens", "model_context_window_exceeded"].includes(value)) return "length";
    if (value === "tool_use") return "tool_calls";
    if (value === "refusal") return "content_filter";
  }
  if (protocol === "gemini") {
    if (["STOP", "OTHER", "LANGUAGE", "NO_IMAGE", "FINISH_REASON_UNSPECIFIED"].includes(value))
      return "stop";
    if (value === "MAX_TOKENS") return "length";
    if (
      [
        "SAFETY",
        "RECITATION",
        "BLOCKLIST",
        "PROHIBITED_CONTENT",
        "SPII",
        "IMAGE_SAFETY",
        "IMAGE_PROHIBITED_CONTENT",
      ].includes(value)
    )
      return "content_filter";
  }
  throw new ModelError(502, "conversion_loss", "Provider termination reason cannot be represented");
}

export function blockedPrompt(body: Record<string, unknown>): boolean {
  const reason = optionalObject(body.promptFeedback).blockReason;
  return typeof reason === "string" && reason.length > 0 && reason !== "BLOCK_REASON_UNSPECIFIED";
}

function hasCompletionValue(value: unknown): boolean {
  return value !== null && value !== undefined;
}

export function hasChoiceFinishReason(body: Record<string, unknown>): boolean {
  return (
    Array.isArray(body.choices) &&
    body.choices.some((raw) => hasCompletionValue(optionalObject(raw).finish_reason))
  );
}

export function hasConversationCompletion(
  protocol: Protocol,
  body: Record<string, unknown>,
  type: unknown = body.type,
): boolean {
  if (protocol === "responses") return isResponsesTerminalEvent(type);
  if (protocol === "messages" && type === "message_stop") return true;
  return streamFinishMarker(protocol, body, type) !== undefined;
}

export function streamFinishMarker(
  protocol: Protocol,
  body: Record<string, unknown>,
  type: unknown,
): string | undefined {
  if (protocol === "responses") return undefined;
  if (protocol === "messages") {
    const reason = optionalObject(body.delta).stop_reason;
    return type === "message_delta" && typeof reason === "string" && reason ? reason : undefined;
  }
  if (protocol === "gemini" && blockedPrompt(body))
    return String(optionalObject(body.promptFeedback).blockReason);
  const entries = protocol === "chat" ? body.choices : body.candidates;
  if (!Array.isArray(entries)) return undefined;
  const field = protocol === "chat" ? "finish_reason" : "finishReason";
  for (const raw of entries) {
    const reason = optionalObject(raw)[field];
    if (typeof reason === "string" && reason) return reason;
  }
}

export function isResponsesTerminalEvent(type: unknown): boolean {
  return type === "response.completed" || type === "response.incomplete";
}

export function isNamedStreamFailure(type: unknown): boolean {
  return type === "error" || type === "response.failed";
}

export function isConversationTrailer(
  protocol: Protocol,
  body: Record<string, unknown>,
  dialect?: UsageDialect,
  type: unknown = body.type,
  allowEmptyChatDelta = false,
): boolean {
  if (protocol === "chat") {
    return (
      !body.error &&
      (!Array.isArray(body.choices) ||
        body.choices.every((entry) => {
          if (!allowEmptyChatDelta) return false;
          const choice = optionalObject(entry);
          return (
            !hasCompletionValue(choice.finish_reason) &&
            Object.entries(optionalObject(choice.delta)).every(
              ([key, value]) => key === "content" && value === "",
            )
          );
        }))
    );
  }
  if (protocol === "messages")
    return (
      type === "message_stop" ||
      type === "ping" ||
      (type === "message_delta" && !hasCompletionValue(optionalObject(body.delta).stop_reason))
    );
  return (
    protocol === "gemini" &&
    !body.error &&
    Boolean(dialect === "openai" || dialect === "anthropic" ? body.usage : body.usageMetadata) &&
    (!Array.isArray(body.candidates) ||
      !body.candidates.some((entry) => optionalObject(entry).content))
  );
}

export function responsesIncompleteFinish(body: Record<string, unknown>, strict: boolean): Finish {
  const reason =
    optionalObject(optionalObject(body.response).incomplete_details).reason ??
    optionalObject(body.incomplete_details).reason;
  return strict
    ? (finishReason("responses", reason) ?? "length")
    : reason === "content_filter"
      ? "content_filter"
      : "length";
}
