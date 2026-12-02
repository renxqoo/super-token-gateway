import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Protocol, UsageDialect } from "@gateway/kernel";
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
  throw new GatewayError(
    502,
    "conversion_loss",
    "Provider termination reason cannot be represented",
  );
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
): boolean {
  if (protocol === "chat") return hasChoiceFinishReason(body);
  if (protocol === "messages")
    return (
      body.type === "message_stop" || hasCompletionValue(optionalObject(body.delta).stop_reason)
    );
  if (protocol === "gemini")
    return (
      (Array.isArray(body.candidates) &&
        body.candidates.some((raw) => hasCompletionValue(optionalObject(raw).finishReason))) ||
      blockedPrompt(body)
    );
  return body.type === "response.completed" || body.type === "response.incomplete";
}

export function isConversationTrailer(
  protocol: Protocol,
  body: Record<string, unknown>,
  dialect?: UsageDialect,
): boolean {
  if (protocol === "chat")
    return !body.error && (!Array.isArray(body.choices) || body.choices.length === 0);
  if (protocol === "messages")
    return (
      body.type === "message_stop" ||
      body.type === "ping" ||
      (body.type === "message_delta" && !hasCompletionValue(optionalObject(body.delta).stop_reason))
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
