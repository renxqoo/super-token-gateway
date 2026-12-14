import { readChatContent, readChatReasoning } from "./conversation-text.ts";
import { ModelError, providerObject as object, optionalObject, text } from "../values/errors.ts";
import { hasChatToolDelta } from "./sse.ts";
import { readChatCitations } from "./response-citations.ts";
import { finishReason } from "./finish.ts";
import { readUpstreamRefusal, type Completion } from "./response.ts";
import { observeChatContent, observePlaintext, observeToolPlaintext } from "./plaintext.ts";
import type { StreamDecoder, StreamDecoderContext, StreamNonTextOutput } from "./stream-decode.ts";

export function createChatStreamDecoder({
  target,
  convert,
  observed,
  metering,
  converter,
  reasoningPath,
}: StreamDecoderContext): StreamDecoder {
  return {
    providerError: () => undefined,
    chatCitations: () => undefined,
    decode(_event, body, _rawType, trackSourceContent, pushDelta) {
      let hasSourceText = false;
      let hasChatTool = false;
      let hasNamedTool = false;
      let nonTextOutput: StreamNonTextOutput | undefined;
      let addsThought = false;
      let finish: Completion["finish"] | undefined;
      const choices = Array.isArray(body.choices) ? body.choices : [];
      if (choices.length > 1) observed.capture?.disallowPlainChat();
      if (convert && choices.length > 1)
        throw new ModelError(502, "conversion_loss", "Multiple stream choices cannot be converted");
      for (const raw of choices) {
        const choice = object(raw);
        const index = Number(choice.index ?? 0);
        if (index !== 0)
          throw new ModelError(502, "invalid_upstream", "Choice index exceeds requested count");
        const rawDelta = choice.delta;
        let reasoningDelta: string | undefined;
        if (rawDelta !== null && typeof rawDelta === "object" && !Array.isArray(rawDelta)) {
          const d = rawDelta as Record<string, unknown>;
          metering.observeChatDelta(
            choices.length === 1 &&
              !d.tool_calls &&
              !d.function_call &&
              !d.audio &&
              !d.refusal &&
              (d.content === null || d.content === undefined || typeof d.content === "string"),
            typeof d.content === "string" && d.content.length > 0,
          );
          observed.capture?.observeChatFields(d);
          if (d.audio) {
            observed.capture?.invalidate();
            if (text(optionalObject(d.audio).data)) (nonTextOutput ??= {}).audio = true;
          }
          if (trackSourceContent && !hasChatTool) hasChatTool = hasChatToolDelta(d);
          reasoningDelta = readChatReasoning(d, reasoningPath, convert);
          if (!convert && !reasoningDelta) reasoningDelta = text(d.reasoning_content);
          if (reasoningDelta) {
            addsThought = true;
            observePlaintext(observed, reasoningDelta, "reasoning", index);
          }
          if (observeChatContent(observed, d.content, index)) hasSourceText = true;
          if (typeof d.refusal === "string" && d.refusal.length > 0) {
            hasSourceText = true;
            observePlaintext(observed, d.refusal, "refusal", index);
          }
          if (
            d.function_call &&
            typeof d.function_call === "object" &&
            !Array.isArray(d.function_call)
          ) {
            const fn = optionalObject(d.function_call);
            hasNamedTool ||= Boolean(text(fn.name).trim());
            observeToolPlaintext(observed, fn, index, 0);
          }
          if (Array.isArray(d.tool_calls)) {
            for (const rawCall of d.tool_calls) {
              const call = optionalObject(rawCall);
              const fn = optionalObject(call.function);
              hasNamedTool ||= Boolean(text(fn.name).trim());
              observeToolPlaintext(observed, fn, index, Number(call.index ?? 0));
            }
          }
        }
        if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
          if (typeof choice.finish_reason !== "string" || !choice.finish_reason)
            throw new ModelError(502, "invalid_upstream", "Invalid choice completion reason");
          metering.markChatCompleted(choice.finish_reason);
          observed.capture?.observeChatFinish(index, choice.finish_reason);
        }
        if (convert) {
          const delta = optionalObject(choice.delta);
          const refusal = readUpstreamRefusal(delta.refusal ?? "");
          if (delta.audio || delta.function_call || (refusal && target !== "responses"))
            throw new ModelError(502, "conversion_loss", "Unsupported stream delta");
          if (refusal) pushDelta({ type: "refusal", index: 0, text: refusal });
          const citations = readChatCitations(delta.annotations);
          if (citations.length) {
            if (target !== "responses")
              throw new ModelError(502, "conversion_loss", "Target cannot preserve Chat citations");
            for (const citation of citations) converter!.retainCitation(citation);
          }
          if (reasoningDelta) pushDelta({ type: "reasoning", index: 0, text: reasoningDelta });
          for (const value of readChatContent(delta.content))
            pushDelta({ type: "text", index: 0, text: value });
          if (Array.isArray(delta.tool_calls))
            for (const rawCall of delta.tool_calls) {
              const call = object(rawCall);
              const fn = optionalObject(call.function);
              pushDelta({
                type: "tool",
                index: Number(call.index ?? 0) + 1,
                text: text(fn.arguments),
                ...(call.id ? { id: text(call.id) } : {}),
                ...(fn.name ? { name: text(fn.name) } : {}),
              });
            }
          finish = finishReason("chat", choice.finish_reason) ?? finish;
        }
      }
      return {
        terminal: false,
        hasSourceText,
        hasChatTool,
        hasNamedTool,
        ...(nonTextOutput && { nonTextOutput }),
        addsThought,
        finish,
      };
    },
  };
}
