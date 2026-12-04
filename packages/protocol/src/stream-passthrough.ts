import { GatewayError, optionalObject, providerObject as object, text } from "@gateway/contracts";
import type { Protocol } from "@gateway/kernel";
import { finishReason } from "./finish.ts";
import { copyExact } from "./json.ts";
import { observePlaintext, type PlaintextStats } from "./plaintext.ts";
import { encodeSSE, type SSEEvent } from "./sse.ts";
import type { StreamDelta } from "./stream-encode.ts";
import type { Completion } from "./response.ts";

const passthroughEncoder = new TextEncoder();

export function encodeSameProtocolEvent(
  source: Protocol,
  model: string,
  includeChatUsage: boolean,
  event: SSEEvent,
  body: Record<string, unknown>,
): Uint8Array | undefined {
  let modified = false;
  if (source === "chat" && !includeChatUsage && Object.hasOwn(body, "usage")) {
    if (
      Array.isArray(body.choices) &&
      body.choices.length === 0 &&
      body.usage !== null &&
      body.usage !== undefined
    ) {
      return undefined;
    }
    delete body.usage;
    modified = true;
  }
  if (typeof body.model === "string" && body.model !== model) {
    body.model = model;
    modified = true;
  }
  const nested = optionalObject(body.message);
  if (typeof nested.model === "string" && nested.model !== model) {
    body.message = copyExact(nested, { ...nested, model });
    modified = true;
  }
  if (body.response && typeof optionalObject(body.response).model === "string") {
    const respObj = body.response as Record<string, unknown>;
    if (respObj.model !== model) {
      body.response = copyExact(respObj, { ...respObj, model });
      modified = true;
    }
  }
  return !modified &&
    event.event === "message" &&
    event.wire.startsWith("data: ") &&
    event.wire.indexOf("\n") === event.wire.length - 2
    ? (event.wireBytes ?? passthroughEncoder.encode(event.wire))
    : encodeSSE(body, event.event === "message" ? undefined : event.event);
}

export function consumeMessagesStreamEvent(
  event: SSEEvent,
  body: Record<string, unknown>,
  sameProtocol: boolean,
  observedOutput: PlaintextStats,
  pushDelta: (delta: StreamDelta) => void,
): { hasSourceText: boolean; addsThought: boolean; finish?: Completion["finish"] } {
  let hasSourceText = false;
  let addsThought = false;
  let finish: Completion["finish"] | undefined;
  const type = text(body.type, event.event);
  const index = Number(body.index ?? 0);
  if (type === "content_block_start") {
    const block = object(body.content_block);
    if (block.type === "tool_use") {
      const toolName = text(block.name);
      observePlaintext(observedOutput, toolName, "tool_name", index);
      pushDelta({
        type: "tool",
        index,
        text: "",
        id: text(block.id),
        name: toolName,
      });
    } else if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
      hasSourceText = true;
      observePlaintext(observedOutput, block.text, "text", index);
      pushDelta({ type: "text", index, text: block.text });
    } else if (
      block.type === "thinking" &&
      typeof block.thinking === "string" &&
      block.thinking.length > 0
    ) {
      addsThought = true;
      observePlaintext(observedOutput, block.thinking, "reasoning", index);
      pushDelta({ type: "reasoning", index, text: block.thinking });
    } else if (block.type === "redacted_thinking") {
      observedOutput.capture?.invalidate();
    } else if (block.type !== "text" && block.type !== "thinking") {
      observedOutput.capture?.invalidate();
      if (!sameProtocol)
        throw new GatewayError(502, "conversion_loss", "Unsupported Anthropic stream block");
    }
  }
  if (type === "content_block_delta") {
    const delta = object(body.delta);
    if (delta.type === "text_delta") {
      const dt = text(delta.text);
      if (dt.length > 0) {
        hasSourceText = true;
        observePlaintext(observedOutput, dt, "text", index);
      }
      pushDelta({ type: "text", index, text: dt });
    } else if (delta.type === "thinking_delta") {
      const dt = text(delta.thinking);
      addsThought = dt.length > 0;
      observePlaintext(observedOutput, dt, "reasoning", index);
      pushDelta({ type: "reasoning", index, text: dt });
    } else if (delta.type === "signature_delta" || delta.type === "citations_delta") {
      void 0;
    } else if (delta.type === "input_json_delta") {
      const dt = text(delta.partial_json);
      observePlaintext(observedOutput, dt, "tool_arguments", index);
      pushDelta({ type: "tool", index, text: dt });
    } else {
      observedOutput.capture?.invalidate();
      if (!sameProtocol)
        throw new GatewayError(502, "conversion_loss", "Unsupported Anthropic delta");
    }
  }
  if (type === "message_delta" && !sameProtocol) {
    finish = finishReason("messages", optionalObject(body.delta).stop_reason);
  }
  return { hasSourceText, addsThought, ...(finish ? { finish } : {}) };
}
