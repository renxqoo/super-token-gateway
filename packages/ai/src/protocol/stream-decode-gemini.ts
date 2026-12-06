import { ModelError, providerObject as object, optionalObject, text } from "../values/errors.ts";
import { signedGeminiCallId } from "./gemini-call-id.ts";
import { stringifyExact } from "./json.ts";
import { blockedPrompt, finishReason, hasConversationCompletion } from "./finish.ts";
import { isGeminiThoughtMetadata, newCallId, type Completion } from "./response.ts";
import { observePlaintext } from "./plaintext.ts";
import type { StreamDecoder, StreamDecoderContext, StreamNonTextOutput } from "./stream-decode.ts";

export function createGeminiStreamDecoder({
  convert,
  maxAggregate,
  observed,
}: StreamDecoderContext): StreamDecoder {
  let calls: Map<string, { args: string; name: string; signature?: string }> | undefined;
  let retainedCallBytes = 0;
  return {
    providerError: () => undefined,
    chatCitations: () => undefined,
    decode(_event, body, _rawType, _trackSourceContent, pushDelta) {
      const terminal = hasConversationCompletion("gemini", body);
      let finish: Completion["finish"] | undefined = blockedPrompt(body)
        ? "content_filter"
        : undefined;
      let hasSourceText = false;
      let nonTextOutput: StreamNonTextOutput | undefined;
      let addsThought = false;
      const candidates = Array.isArray(body.candidates) ? body.candidates : [];
      if (convert && candidates.length > 1)
        throw new ModelError(502, "conversion_loss", "Multiple candidates cannot be converted");
      for (const raw of candidates) {
        const candidate = object(raw);
        if (Number(candidate.index ?? 0) !== 0) {
          throw new ModelError(502, "invalid_upstream", "Candidate index exceeds requested count");
        }
        const content = optionalObject(candidate.content);
        if (Array.isArray(content.parts))
          for (let index = 0; index < content.parts.length; index++) {
            const part = object(content.parts[index]);
            if (part.thought === true && typeof part.text === "string") {
              if (part.text.length > 0) {
                addsThought = true;
                observePlaintext(observed, part.text, "reasoning", Number(candidate.index ?? 0));
              }
              pushDelta({ type: "reasoning", index: 0, text: part.text });
              continue;
            }
            if (typeof part.text === "string") {
              if (part.text.length > 0) {
                hasSourceText = true;
                observePlaintext(observed, part.text, "text", Number(candidate.index ?? 0));
              }
              pushDelta({ type: "text", index: 0, text: part.text });
            } else if (part.functionCall) {
              const call = object(part.functionCall);
              const args = stringifyExact(call.args ?? {});
              const known = (calls ??= new Map());
              const nativeId = text(call.id);
              const callName = text(call.name);
              const signature = text(part.thoughtSignature ?? part.thought_signature);
              const candidateIndex = Number(candidate.index ?? 0);
              const identity = nativeId
                ? JSON.stringify([candidateIndex, nativeId])
                : JSON.stringify([candidateIndex, index, callName, args, signature]);
              const prior = known.get(identity);
              if (prior) {
                if (
                  prior.args !== args ||
                  prior.name !== callName ||
                  (convert && signature && prior.signature !== signature)
                )
                  throw new ModelError(
                    502,
                    "conversion_loss",
                    "Cannot preserve changing Gemini tool snapshots",
                  );
                continue;
              }
              const id = nativeId || newCallId();
              const callIndex = known.size + 1;
              retainedCallBytes +=
                Buffer.byteLength(identity) +
                Buffer.byteLength(args) +
                Buffer.byteLength(callName) +
                Buffer.byteLength(signature);
              if (retainedCallBytes > maxAggregate)
                throw new ModelError(
                  502,
                  "conversion_limit",
                  "Gemini tool snapshot aggregate exceeds limit",
                );
              known.set(identity, { args, name: callName, ...(signature ? { signature } : {}) });
              observePlaintext(observed, callName, "tool_name", callIndex);
              observePlaintext(observed, args, "tool_arguments", callIndex);
              pushDelta({
                type: "tool",
                index: callIndex,
                text: args,
                id: convert ? (signedGeminiCallId(nativeId, signature) ?? id) : id,
                name: callName,
              });
            } else if (isGeminiThoughtMetadata(part)) {
              continue;
            } else {
              observed.capture?.invalidate();
              if (convert)
                throw new ModelError(502, "conversion_loss", "Unsupported Gemini stream part");
              const media = optionalObject(
                part.inlineData ?? part.inline_data ?? part.fileData ?? part.file_data,
              );
              const mimeType = text(media.mimeType ?? media.mime_type);
              const output = (nonTextOutput ??= {});
              if (mimeType.startsWith("audio/")) output.audio = true;
              else if (mimeType.startsWith("image/")) output.image = true;
              else output.other = true;
            }
          }
        if (candidate.finishReason && convert)
          finish = finishReason("gemini", candidate.finishReason) ?? finish;
      }
      return {
        terminal,
        hasSourceText,
        ...(nonTextOutput && { nonTextOutput }),
        addsThought,
        finish,
      };
    },
  };
}
