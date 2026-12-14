import { numberLiteral } from "../protocol/json.ts";
import { isKnownRequestParameter } from "../protocol/request-policy.ts";
import { wireReasoningEffort } from "../protocol/request-reasoning.ts";
import { optionalObject } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { MessagesCompatConfig } from "./config.ts";
import { assertSafeFieldPath } from "./guards.ts";

function isPackageInventoryEnvelope(value: unknown): boolean {
  const envelope = optionalObject(value);
  const { version, packages, ...extra } = envelope;
  return (
    version === 1 &&
    numberLiteral(envelope, "version") === undefined &&
    Object.keys(extra).length === 0 &&
    Array.isArray(packages) &&
    packages.every((value) => {
      const { name, version, ...extra } = optionalObject(value);
      return (
        typeof name === "string" &&
        name.trim().length > 0 &&
        (version === undefined || (typeof version === "string" && version.trim().length > 0)) &&
        Object.keys(extra).length === 0
      );
    })
  );
}

function validCompatEnvelopeField(field: string): boolean {
  try {
    return assertSafeFieldPath(field).length === 1 && !isKnownRequestParameter(field);
  } catch {
    return false;
  }
}

export function resolveMessagesCompatibility(
  body: Record<string, unknown>,
  config: MessagesCompatConfig,
) {
  const field = config.envelope_field;
  if (
    !validCompatEnvelopeField(field) ||
    !Object.hasOwn(body, field) ||
    !isPackageInventoryEnvelope(body[field])
  ) {
    return undefined;
  }
  const effort = wireReasoningEffort("messages", body);
  if (typeof effort !== "string" || !config.effort_values.includes(effort)) {
    return { diagnosticField: field };
  }
  return {
    diagnosticField: field,
    thinkingWithEffort: { prefixReasoningHistory: config.prefix_reasoning_history },
  };
}

export function backfillMissingReasoningOnToolTurns(
  payload: Record<string, unknown>,
  upstreamProtocol: Protocol | null,
  reasoningField = "reasoning_content",
): void {
  if (!Array.isArray(payload.messages)) return;
  if (optionalObject(payload.thinking).type === "disabled") return;
  if (payload.reasoning_effort === "none") return;

  if (upstreamProtocol === "chat") {
    const field = !reasoningField.includes(".") ? reasoningField : "reasoning_content";
    let changed = false;
    const next = payload.messages.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
      const msg = raw as Record<string, unknown>;
      if (
        msg.role === "assistant" &&
        Array.isArray(msg.tool_calls) &&
        msg.tool_calls.length > 0 &&
        typeof msg[field] !== "string"
      ) {
        changed = true;
        return { ...msg, [field]: "" };
      }
      return raw;
    });
    if (changed) payload.messages = next;
    return;
  }

  if (upstreamProtocol === "messages") {
    let changed = false;
    const next = payload.messages.map((raw) => {
      if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
      const msg = raw as Record<string, unknown>;
      if (msg.role !== "assistant" || !Array.isArray(msg.content)) return raw;
      const hasToolUse = msg.content.some(
        (block) =>
          block &&
          typeof block === "object" &&
          (block as Record<string, unknown>).type === "tool_use",
      );
      if (!hasToolUse) return raw;
      const hasThinking = msg.content.some((block) => {
        if (!block || typeof block !== "object") return false;
        const t = (block as Record<string, unknown>).type;
        return t === "thinking" || t === "redacted_thinking";
      });
      if (hasThinking) return raw;
      changed = true;
      return {
        ...msg,
        content: [{ type: "thinking", thinking: "" }, ...msg.content],
      };
    });
    if (changed) payload.messages = next;
  }
}

export function stripCustomToolType(
  payload: Record<string, unknown>,
  upstreamProtocol: Protocol | null,
): void {
  if (upstreamProtocol !== "messages" || !Array.isArray(payload.tools)) return;
  let changed = false;
  const next = payload.tools.map((raw) => {
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
    const tool = raw as Record<string, unknown>;
    if (tool.type === "custom") {
      changed = true;
      const copy = { ...tool };
      delete copy.type;
      return copy;
    }
    return raw;
  });
  if (changed) payload.tools = next;
}
