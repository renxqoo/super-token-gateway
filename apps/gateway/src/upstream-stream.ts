import { mapChatCitationTitle } from "./citation-moderation.ts";
import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Operation, Protocol } from "@gateway/kernel";
import { isConversationalOperation } from "@gateway/plugin-engine";
import type { PluginPipelineEngine } from "@gateway/plugin-engine";
import {
  hasChatToolDelta,
  hasChoiceFinishReason,
  hasConversationCompletion,
  copyExact,
  encodeSSE,
  parseProviderJson,
  SSEParser,
} from "@gateway/protocol";
import { createTerminalBuffer, STREAM_TERMINAL_BUFFER_BYTES } from "./stream-relay.ts";

type ObjectValue = Record<string, unknown>;
export type ReviewedOperation = Protocol | "completions";
type ContentProtocol = Exclude<ReviewedOperation, "responses">;
type Session = ReturnType<PluginPipelineEngine["createStreamSession"]>;
type FinalResult = Awaited<ReturnType<Session["finalize"]>>;
type Render = (text: string) => Uint8Array;
type Lane = { render: Render; end?: number; atomic: boolean };
export type ReviewedFrame = { chunk: Uint8Array; hasText?: boolean };
type Queued =
  | (ReviewedFrame & { completion: boolean; onCommit: boolean; bytes: number })
  | { lane: Lane; onCommit: boolean };

const MODERATED_SUFFIX_BYTES = 4 * STREAM_TERMINAL_BUFFER_BYTES;

export function isReviewedOperation(operation: Operation): operation is ReviewedOperation {
  return operation === "completions" || isConversationalOperation(operation);
}

function messagesText(index: number, text: string): Uint8Array {
  return encodeSSE(
    { type: "content_block_delta", index, delta: { type: "text_delta", text } },
    "content_block_delta",
  );
}

function choiceFrame(body: ObjectValue, choice: ObjectValue, output: ObjectValue): Uint8Array {
  const part = copyExact(choice, { ...choice, ...output, finish_reason: null });
  const packet: ObjectValue = copyExact(body, { ...body, choices: [part] });
  if (packet.usage !== null) delete packet.usage;
  return encodeSSE(packet);
}

function chatDelta(body: ObjectValue, choice: ObjectValue, delta: ObjectValue): Uint8Array {
  return choiceFrame(body, choice, { delta });
}

function singleCandidate(raw: unknown): ObjectValue {
  const candidates = Array.isArray(raw) ? raw : [];
  const candidate = optionalObject(candidates[0]);
  if (candidates.length > 1 || Number(candidate.index ?? 0) !== 0)
    throw new GatewayError(502, "invalid_upstream", "Reviewed stream has more than one candidate");
  return candidate;
}

function withoutChoiceSourceText(source: ObjectValue): ObjectValue {
  const choice: ObjectValue = copyExact(source, { ...source });
  delete choice.logprobs;
  delete choice.message;
  return choice;
}

export function withoutGeminiSourceText(candidate: ObjectValue): ObjectValue {
  const result = copyExact(candidate, { ...candidate });
  delete result.avgLogprobs;
  delete result.logprobsResult;
  const grounding = optionalObject(candidate.groundingMetadata);
  if (Array.isArray(grounding.groundingSupports)) {
    result.groundingMetadata = copyExact(grounding, {
      ...grounding,
      groundingSupports: grounding.groundingSupports.map((raw) => {
        const support = optionalObject(raw);
        const segment = optionalObject(support.segment);
        if (segment.text === undefined) return raw;
        const position: ObjectValue = copyExact(segment, { ...segment });
        delete position.text;
        return copyExact(support, { ...support, segment: position });
      }),
    });
  }
  return result;
}

function geminiParts(
  body: ObjectValue,
  candidate: ObjectValue,
  content: ObjectValue,
  parts: unknown[],
): Uint8Array {
  const safeCandidate = withoutGeminiSourceText(candidate);
  const stripped: ObjectValue = copyExact(safeCandidate, {
    ...safeCandidate,
    content: copyExact(content, { ...content, parts }),
  });
  delete stripped.finishReason;
  delete stripped.finishMessage;
  const frame: ObjectValue = copyExact(body, { ...body, candidates: [stripped] });
  delete frame.usageMetadata;
  return encodeSSE(frame);
}

function findEditedBoundary(
  source: string,
  approved: string,
  offset: number,
  estimate: number,
): number {
  const radius = 16_384;
  const start = Math.max(0, estimate - radius);
  const window = approved.slice(start, estimate + radius);
  for (const width of [16, 8, 4]) {
    if (offset < width || source.length - offset < width) continue;
    const anchor = source.slice(offset - width, offset + width);
    const match = window.indexOf(anchor);
    if (match >= 0 && window.indexOf(anchor, match + 1) < 0) return start + match + width;
  }
  return estimate;
}

function textBoundaryMap(source: string, approved: string): (offset: number) => number {
  if (source === approved) return (offset) => offset;
  const contained = approved.indexOf(source);
  if (contained >= 0)
    return (offset) => (offset === source.length ? approved.length : contained + offset);

  let prefix = 0;
  while (prefix < source.length && prefix < approved.length && source[prefix] === approved[prefix])
    prefix++;
  let suffix = 0;
  while (
    suffix < source.length - prefix &&
    suffix < approved.length - prefix &&
    source[source.length - 1 - suffix] === approved[approved.length - 1 - suffix]
  )
    suffix++;
  return (offset) => {
    if (offset === source.length) return approved.length;
    if (offset <= prefix) return offset;
    if (offset >= source.length - suffix) return approved.length - (source.length - offset);
    const sourceWidth = source.length - prefix - suffix;
    const approvedWidth = approved.length - prefix - suffix;
    const estimate = prefix + Math.floor(((offset - prefix) * approvedWidth) / sourceWidth);
    return findEditedBoundary(source, approved, offset, estimate);
  };
}

function scalarBoundary(text: string, offset: number): number {
  const unit = text.charCodeAt(offset);
  const previous = text.charCodeAt(offset - 1);
  return unit >= 0xdc00 && unit <= 0xdfff && previous >= 0xd800 && previous <= 0xdbff
    ? offset + 1
    : offset;
}

export function splitApprovedText(source: string, approved: string): (part: string) => string {
  const boundary = textBoundaryMap(source, approved);
  let sourceEnd = 0;
  let delivered = 0;
  return (part) => {
    sourceEnd += part.length;
    const end = Math.max(delivered, scalarBoundary(approved, boundary(sourceEnd)));
    const text = approved.slice(delivered, end);
    delivered = end;
    return text;
  };
}

export function createConversationModeration(
  protocol: ContentProtocol,
  openSession: () => Session,
  requestId: string,
  model: string,
  reasoningPath?: readonly string[],
) {
  const lanes: Lane[] = [];
  const pending: Queued[] = [];
  const messageLanes = new Map<number, Lane>();
  const heldAudio: Uint8Array[] = [];
  const heldChatAnnotations: Uint8Array[] = [];
  const citationAudit: FinalResult["audit"] = [];
  let session: Session | undefined;
  let citationSession: Session | undefined;
  let blockedCitation: FinalResult | undefined;
  let tailLane: Lane | undefined;
  let chatField:
    "reasoning" | "custom_reasoning" | "content" | "parts" | "refusal" | "transcript" | undefined;
  const customReasoningKey =
    reasoningPath?.length === 1 && reasoningPath[0] !== "reasoning_content"
      ? reasoningPath[0]
      : undefined;
  let pendingBytes = 0;
  let sourceText = "";
  let sourceBytes = 0;
  let approvedText = "";
  let approvedBytes = 0;
  let chatSourceContent = "";
  let chatApprovedContent = "";
  let deliveredChars = 0;
  let heldTextBytes = 0;
  let highestMessageIndex = -1;
  let identity: ObjectValue | undefined;
  let notice = "";

  function assertBudget(): void {
    if (
      sourceBytes > MODERATED_SUFFIX_BYTES ||
      pendingBytes + heldTextBytes > MODERATED_SUFFIX_BYTES
    )
      throw new GatewayError(502, "stream_interrupted", "Moderated stream suffix exceeds limit");
  }

  function hold(entry: Queued, bytes: number): void {
    pending.push(entry);
    pendingBytes += bytes;
    assertBudget();
  }

  function holdAudio(chunk: Uint8Array): void {
    heldAudio.push(chunk);
    pendingBytes += chunk.byteLength;
    assertBudget();
  }

  function closeLane(lane: Lane | undefined, onCommit = false): void {
    if (!lane || lane.end !== undefined) return;
    lane.end = sourceText.length;
    hold({ lane, onCommit }, 32);
  }

  function laneFor(index: number | undefined, render: Render, atomic: boolean): Lane {
    const existing = index === undefined ? tailLane : messageLanes.get(index);
    if (existing) return existing;
    if (lanes.length >= 128)
      throw new GatewayError(502, "stream_interrupted", "Moderated stream has too many text parts");
    const lane = { render, atomic };
    lanes.push(lane);
    if (index === undefined) tailLane = lane;
    else messageLanes.set(index, lane);
    return lane;
  }

  function addApproved(text: string): void {
    approvedText += text;
    const bytes = Buffer.byteLength(text);
    approvedBytes += bytes;
    heldTextBytes += bytes;
  }

  function readApproved(end: number): string {
    const boundary = Math.max(deliveredChars, scalarBoundary(approvedText, end));
    const text = approvedText.slice(deliveredChars, boundary);
    heldTextBytes -= Buffer.byteLength(text);
    deliveredChars = boundary;
    return text;
  }

  function releaseReady(output: ReviewedFrame[]): void {
    let count = 0;
    for (const entry of pending) {
      if (entry.onCommit) break;
      if ("lane" in entry) {
        const { end, render, atomic } = entry.lane;
        if (!session?.preservesTextPositions()) break;
        const available = Math.min(approvedText.length, end!);
        if (atomic && available < end!) break;
        const text = readApproved(available);
        if (text || atomic) output.push({ chunk: render(text), hasText: text.length > 0 });
        if (available < end!) break;
        pendingBytes -= 32;
      } else {
        output.push(entry);
        pendingBytes -= entry.bytes;
      }
      count++;
    }
    if (count > 0) pending.splice(0, count);
  }

  async function reviewCitation(
    raw: unknown,
    field: "cited_text" | "title" = "cited_text",
  ): Promise<unknown> {
    const citation = optionalObject(raw);
    const text = citation[field];
    if (blockedCitation || typeof text !== "string" || !text) return raw;
    citationSession = openSession();
    const { emit } = await citationSession.push(text);
    const result = await citationSession.finalize();
    citationSession = undefined;
    citationAudit.push(...result.audit);
    if (result.blocked) blockedCitation = result;
    return copyExact(citation, { ...citation, [field]: emit + result.emit });
  }

  function noticeFrames(): Uint8Array[] {
    if (protocol === "chat" || protocol === "completions") {
      const envelope = identity ?? {
        id: `gen_${requestId.replaceAll("-", "")}`,
        object: protocol === "chat" ? "chat.completion.chunk" : "text_completion",
        model,
      };
      const output = protocol === "chat" ? { delta: { content: notice } } : { text: notice };
      return [choiceFrame(envelope, { index: 0 }, output)];
    }
    if (protocol === "gemini")
      return [geminiParts(identity ?? {}, { index: 0 }, { role: "model" }, [{ text: notice }])];
    const index = highestMessageIndex + 1;
    return [
      encodeSSE(
        { type: "content_block_start", index, content_block: { type: "text", text: "" } },
        "content_block_start",
      ),
      messagesText(index, notice),
      encodeSSE({ type: "content_block_stop", index }, "content_block_stop"),
    ];
  }

  return {
    async consume(chunk: Uint8Array, terminal: boolean) {
      const output: ReviewedFrame[] = [];
      let chars = 0;
      let blocked = false;
      let active: Lane | undefined;

      function publish(chunk: Uint8Array, hasText?: boolean, completion = false): void {
        const frame = { chunk, ...(hasText !== undefined ? { hasText } : {}) };
        if (terminal || completion || pending.length > 0) {
          const bytes = Math.max(chunk.byteLength, 32);
          hold({ ...frame, completion, onCommit: terminal || completion, bytes }, bytes);
        } else output.push(frame);
      }

      async function review(
        text: string,
        render: Render,
        index?: number,
        atomic = false,
      ): Promise<void> {
        if (!text.length) return;
        const lane = laneFor(index, render, atomic);
        lane.render = render;
        active = lane;
        chars += text.length;
        sourceText += text;
        sourceBytes += Buffer.byteLength(text);
        assertBudget();
        const decision = await (session ??= openSession()).push(text);
        blocked = decision.blocked;
        if (!blocked) addApproved(decision.emit);
      }

      function result() {
        if (!blocked) {
          releaseReady(output);
          if (
            !terminal &&
            pending.length === 0 &&
            active &&
            active.end === undefined &&
            !active.atomic
          ) {
            const text = readApproved(approvedText.length);
            if (text) output.push({ chunk: active.render(text), hasText: true });
          }
          assertBudget();
        }
        return { output, chars, blocked };
      }

      function closeTail() {
        closeLane(tailLane, terminal);
        tailLane = undefined;
      }
      const events = new SSEParser(MODERATED_SUFFIX_BYTES).feed(chunk, true);
      if (events.length > 1)
        throw new GatewayError(502, "invalid_upstream", "Expected one client stream event");
      const event = events[0];
      if (!event?.data || event.data === "[DONE]") {
        if (protocol !== "messages" && terminal) closeTail();
        publish(chunk, undefined, event?.data === "[DONE]");
        return result();
      }
      const body = optionalObject(parseProviderJson(event.data));
      const kind = typeof body.type === "string" ? body.type : event.event;
      const completion =
        protocol === "completions"
          ? hasChoiceFinishReason(body)
          : hasConversationCompletion(protocol, body);
      if (event.event === "error" || body.error || kind === "error") {
        publish(chunk, false);
        return result();
      }
      if (protocol === "messages") {
        const index = typeof body.index === "number" ? body.index : 0;
        const delta = optionalObject(body.delta);
        const block = optionalObject(body.content_block);
        if (kind === "content_block_start") {
          highestMessageIndex = Math.max(highestMessageIndex, index);
          const text = block.type === "text" && typeof block.text === "string" ? block.text : "";
          if (text || Array.isArray(block.citations)) {
            const safeBlock: ObjectValue = copyExact(block, { ...block });
            if (text) safeBlock.text = "";
            if (Array.isArray(block.citations)) {
              const citations: unknown[] = [];
              for (const citation of block.citations)
                citations.push(await reviewCitation(citation));
              safeBlock.citations = citations;
            }
            blocked = blockedCitation !== undefined;
            if (blocked) return result();
            publish(encodeSSE(copyExact(body, { ...body, content_block: safeBlock }), event.event));
            await review(text, (approved) => messagesText(index, approved), index);
          } else publish(chunk);
        } else if (kind === "content_block_delta" && delta.type === "citations_delta") {
          const citation = await reviewCitation(delta.citation);
          blocked = blockedCitation !== undefined;
          if (blocked) return result();
          publish(
            encodeSSE(
              copyExact(body, { ...body, delta: copyExact(delta, { ...delta, citation }) }),
              event.event,
            ),
          );
        } else if (
          kind === "content_block_delta" &&
          delta.type === "text_delta" &&
          typeof delta.text === "string"
        ) {
          await review(
            delta.text,
            (approved) =>
              encodeSSE(
                copyExact(body, {
                  ...body,
                  delta: copyExact(delta, { ...delta, text: approved }),
                }),
                event.event,
              ),
            index,
          );
        } else {
          if (kind === "content_block_stop") closeLane(messageLanes.get(index), terminal);
          if (completion) for (const lane of messageLanes.values()) closeLane(lane, true);
          publish(chunk, undefined, completion);
        }
        return result();
      }
      if (protocol === "completions") {
        const choice = withoutChoiceSourceText(singleCandidate(body.choices));
        identity ??= typeof body.id === "string" ? body : undefined;
        const text = typeof choice.text === "string" ? choice.text : "";
        await review(text, (approved) => choiceFrame(body, choice, { text: approved }));
        if (blocked) return result();
        if (completion || terminal) closeTail();
        if (!text || completion || body.usage) {
          const residual = text ? copyExact(choice, { ...choice, text: "" }) : choice;
          const choices = Object.keys(choice).length ? [residual] : body.choices;
          publish(encodeSSE(copyExact(body, { ...body, choices })), undefined, completion);
        }
        return result();
      }
      if (protocol === "chat") {
        const source = singleCandidate(body.choices);
        const choice = withoutChoiceSourceText(source);
        const originalDelta = optionalObject(choice.delta);
        const { annotations, ...remainingDelta } = originalDelta;
        const delta =
          annotations === undefined ? originalDelta : copyExact(originalDelta, remainingDelta);
        if (annotations !== undefined) {
          choice.delta = delta;
          if (Array.isArray(annotations) && annotations.length) {
            const reviewed: unknown[] = [];
            for (const raw of annotations) {
              const annotation = optionalObject(raw);
              const citation = optionalObject(annotation.url_citation);
              if (annotation.type === "url_citation" && typeof citation.title === "string") {
                const approved = optionalObject(await reviewCitation(citation, "title"));
                if (blockedCitation) return { chars: 0, blocked: true, output: [] };
                reviewed.push(mapChatCitationTitle(annotation, () => String(approved.title ?? "")));
              } else reviewed.push(raw);
            }
            const annotationFrame = chatDelta(body, choice, { annotations: reviewed });
            heldChatAnnotations.push(annotationFrame);
            pendingBytes += annotationFrame.byteLength;
            assertBudget();
          }
        }
        identity ??= typeof body.id === "string" ? body : undefined;
        const boundary = hasChatToolDelta(delta);
        const usage = body.usage !== null && body.usage !== undefined;
        const reasoning =
          typeof delta.reasoning_content === "string" ? delta.reasoning_content : "";
        const customReasoning =
          customReasoningKey && typeof delta[customReasoningKey] === "string"
            ? (delta[customReasoningKey] as string)
            : "";
        const refusal = typeof delta.refusal === "string" ? delta.refusal : "";
        const audio = optionalObject(delta.audio);
        const transcript = typeof audio.transcript === "string" ? audio.transcript : "";
        const sound = typeof audio.data === "string" ? audio.data : "";
        if (
          typeof delta.content !== "string" &&
          !Array.isArray(delta.content) &&
          !reasoning &&
          !customReasoning &&
          !refusal &&
          !transcript &&
          !sound
        ) {
          if (completion || terminal || boundary) closeTail();
          if (
            annotations === undefined ||
            Object.keys(delta).length ||
            completion ||
            terminal ||
            usage
          ) {
            publish(
              source.logprobs || source.message || annotations !== undefined
                ? encodeSSE(copyExact(body, { ...body, choices: [choice] }))
                : chunk,
              undefined,
              completion,
            );
          }
        } else {
          const remaining: ObjectValue = copyExact(delta, { ...delta });
          delete remaining.content;
          if (reasoning) delete remaining.reasoning_content;
          if (customReasoning && customReasoningKey) delete remaining[customReasoningKey];
          if (refusal) delete remaining.refusal;
          if (remaining.role !== undefined) {
            publish(chatDelta(body, choice, { role: remaining.role }), false);
            delete remaining.role;
          }
          if (transcript || sound) {
            const { transcript: _transcript, data: _data, ...details } = audio;
            delete remaining.audio;
            if (Object.keys(details).length)
              publish(chatDelta(body, choice, { audio: copyExact(audio, details) }), false);
            if (sound) holdAudio(chatDelta(body, choice, { audio: { data: sound } }));
          }
          const reviewField = async (field: typeof chatField, text: string, render: Render) => {
            if (text && chatField !== field) closeTail();
            if (text) chatField = field;
            if (field === "content" || field === "parts") {
              chatSourceContent += text;
              await review(text, (approved) => {
                chatApprovedContent += approved;
                return render(approved);
              });
            } else await review(text, render);
          };
          if (reasoning) {
            await reviewField("reasoning", reasoning, (approved) =>
              chatDelta(body, choice, { reasoning_content: approved }),
            );
            if (blocked) return result();
          }
          if (customReasoning && customReasoningKey) {
            await reviewField("custom_reasoning", customReasoning, (approved) =>
              chatDelta(body, choice, { [customReasoningKey]: approved }),
            );
            if (blocked) return result();
          }
          if (typeof delta.content === "string") {
            await reviewField("content", delta.content, (approved) =>
              chatDelta(body, choice, { content: approved }),
            );
          } else if (Array.isArray(delta.content)) {
            for (const raw of delta.content) {
              const part = optionalObject(raw);
              if (typeof part.text === "string" && part.text) {
                await reviewField("parts", part.text, (approved) =>
                  chatDelta(body, choice, {
                    content: [copyExact(part, { ...part, text: approved })],
                  }),
                );
                if (blocked) return result();
              } else {
                closeTail();
                publish(chatDelta(body, choice, { content: [raw] }));
              }
            }
          }
          if (blocked) return result();
          await reviewField("refusal", refusal, (approved) =>
            chatDelta(body, choice, { refusal: approved }),
          );
          if (blocked) return result();
          await reviewField("transcript", transcript, (approved) =>
            chatDelta(body, choice, { audio: { transcript: approved } }),
          );
          if (blocked) return result();
          if (completion || terminal || boundary) closeTail();
          if (Object.keys(remaining).length || completion || usage) {
            const residual = copyExact(choice, { ...choice, delta: remaining });
            publish(
              encodeSSE(copyExact(body, { ...body, choices: [residual] })),
              undefined,
              completion,
            );
          }
        }
        return result();
      }

      identity ??= body;
      const candidate = singleCandidate(body.candidates);
      const content = optionalObject(candidate.content);
      const parts = Array.isArray(content.parts) ? content.parts : [];
      const includesText = parts.some((raw) => {
        const part = optionalObject(raw);
        return typeof part.text === "string" && part.thought !== true;
      });
      if (!includesText) {
        if (parts.length || terminal || completion) closeTail();
        const candidates = [withoutGeminiSourceText(candidate)];
        publish(
          Array.isArray(body.candidates) && body.candidates.length > 0
            ? encodeSSE(copyExact(body, { ...body, candidates }))
            : chunk,
          undefined,
          completion,
        );
        return result();
      }
      for (const raw of parts) {
        const part = optionalObject(raw);
        const hasMetadata = Object.keys(part).some((key) => key !== "text");
        if (part.text === "" && !hasMetadata) continue;
        if (typeof part.text === "string" && part.text.length > 0 && part.thought !== true) {
          if (hasMetadata) closeTail();
          await review(
            part.text,
            (approved) =>
              geminiParts(body, candidate, content, [copyExact(part, { ...part, text: approved })]),
            undefined,
            hasMetadata,
          );
          if (blocked) return result();
          if (hasMetadata) closeTail();
        } else {
          closeTail();
          publish(geminiParts(body, candidate, content, [raw]));
        }
      }
      if (completion || terminal) closeTail();
      if (completion || body.usageMetadata !== undefined) {
        const residual = withoutGeminiSourceText(candidate);
        delete residual.content;
        publish(
          encodeSSE(copyExact(body, { ...body, candidates: [residual] })),
          undefined,
          completion,
        );
      }
      return result();
    },
    isBlocked(): boolean {
      return (
        blockedCitation !== undefined ||
        [session, citationSession].some((open) => open?.isBlocked() ?? false)
      );
    },
    async cancelPending(): Promise<void> {
      await Promise.all([session, citationSession].map((open) => open?.cancelPending()));
    },
    async finalize(): Promise<FinalResult> {
      if (blockedCitation) {
        const reviewed = (await session?.finalize())?.audit ?? [];
        return { ...blockedCitation, audit: [...reviewed, ...citationAudit] };
      }
      const decision = await (session ??= openSession()).finalize();
      const result = { ...decision, audit: [...decision.audit, ...citationAudit] };
      if (result.blocked) return result;
      if (!lanes.length) notice = result.emit;
      else {
        addApproved(result.emit);
        assertBudget();
        for (const lane of lanes) closeLane(lane);
      }
      return result;
    },
    prepareTerminal() {
      const result = createTerminalBuffer(MODERATED_SUFFIX_BYTES);
      const offset = session?.preservesTextPositions()
        ? (position: number) => position
        : textBoundaryMap(sourceText, approvedText);
      let audio = sourceText === approvedText ? heldAudio : [];
      let annotations = heldChatAnnotations;
      for (const entry of pending) {
        if ("lane" in entry) {
          const text = readApproved(offset(entry.lane.end!));
          if (text || entry.lane.atomic) result.push(entry.lane.render(text));
        } else {
          if (entry.completion) {
            if (notice) result.push(...noticeFrames());
            notice = "";
            if (chatSourceContent === chatApprovedContent) result.push(...annotations);
            result.push(...audio);
            annotations = [];
            audio = [];
          }
          result.push(entry.chunk);
        }
      }
      result.push(...audio);
      if (notice)
        throw new GatewayError(502, "invalid_upstream", "Missing completion for moderated output");
      return result;
    },
  };
}
