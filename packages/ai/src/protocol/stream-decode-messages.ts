import { stringifyExact } from "./json.ts";
import { readMessagesText } from "./conversation-text.ts";
import { ModelError, optionalObject, providerObject as object, text } from "../values/errors.ts";
import { finishReason } from "./finish.ts";
import { observePlaintext } from "./plaintext.ts";
import type { Completion } from "./response.ts";
import type { StreamDecoder, StreamDecoderContext } from "./stream-decode.ts";

export function createMessagesStreamDecoder({
  convert,
  observed,
}: StreamDecoderContext): StreamDecoder {
  let toolInputs: Map<number, "complete" | "empty"> | undefined;
  return {
    providerError: () => undefined,
    chatCitations: () => undefined,
    decode(_event, body, type, _trackSourceContent, pushDelta) {
      let hasSourceText = false;
      let hasNamedTool = false;
      let addsThought = false;
      let finish: Completion["finish"] | undefined;
      const index = Number(body.index ?? 0);
      if (type === "content_block_start") {
        const block = object(body.content_block);
        const content = readMessagesText(block, false, convert);
        if (block.type === "tool_use") {
          const toolName = text(block.name);
          if (!toolName.trim() && !convert) return { terminal: false, hasSourceText, addsThought };
          hasNamedTool = Boolean(toolName.trim());
          observePlaintext(observed, toolName, "tool_name", index);
          const input = block.input === undefined ? undefined : object(block.input);
          const args = input && Object.keys(input).length ? stringifyExact(input) : "";
          if (args) observePlaintext(observed, args, "tool_arguments", index);
          (toolInputs ??= new Map()).set(index, args ? "complete" : "empty");
          pushDelta({
            type: "tool",
            index,
            text: args,
            id: text(block.id),
            name: toolName,
          });
        } else if (content?.value) {
          hasSourceText = content.type === "text";
          addsThought = content.type === "reasoning";
          observePlaintext(observed, content.value, content.type, index);
          pushDelta({ type: content.type, index, text: content.value });
        } else if (block.type === "redacted_thinking") {
          observed.capture?.invalidate();
        } else if (block.type !== "text" && block.type !== "thinking") {
          observed.capture?.invalidate();
          if (convert)
            throw new ModelError(502, "conversion_loss", "Unsupported Anthropic stream block");
        }
      }
      if (type === "content_block_delta") {
        const delta = object(body.delta);
        const content = readMessagesText(delta, true, convert);
        if (content) {
          if (content.type === "text") {
            hasSourceText = content.value.length > 0;
            if (hasSourceText) observePlaintext(observed, content.value, "text", index);
          } else {
            addsThought = content.value.length > 0;
            observePlaintext(observed, content.value, "reasoning", index);
          }
          pushDelta({ type: content.type, index, text: content.value });
        } else if (delta.type === "signature_delta" || delta.type === "citations_delta") {
          void 0;
        } else if (delta.type === "input_json_delta") {
          const dt = text(delta.partial_json);
          if (convert && dt && toolInputs?.get(index) === "complete")
            throw new ModelError(
              502,
              "conversion_loss",
              "Tool input contains both a complete object and JSON deltas",
            );
          if (dt) toolInputs?.delete(index);
          observePlaintext(observed, dt, "tool_arguments", index);
          pushDelta({ type: "tool", index, text: dt });
        } else {
          observed.capture?.invalidate();
          if (convert) throw new ModelError(502, "conversion_loss", "Unsupported Anthropic delta");
        }
      }
      if (type === "content_block_stop") {
        const input = toolInputs?.get(index);
        toolInputs?.delete(index);
        if (input === "empty") {
          observePlaintext(observed, "{}", "tool_arguments", index);
          if (convert) pushDelta({ type: "tool", index, text: "{}" });
        }
      }
      if (type === "message_delta" && convert) {
        finish = finishReason("messages", optionalObject(body.delta).stop_reason);
      }
      return {
        terminal: type === "message_stop",
        hasSourceText,
        hasNamedTool,
        addsThought,
        finish,
        ignoreOutputUsage: type === "message_start",
        usageDelta: type === "message_delta",
        ...(type === "content_block_stop"
          ? {
              closedBlock: {
                index: Number(body.index ?? body.output_index ?? 0),
                untracked: false,
              },
            }
          : {}),
      };
    },
  };
}
