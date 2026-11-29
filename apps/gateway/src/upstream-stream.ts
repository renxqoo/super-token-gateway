import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Protocol } from "@gateway/kernel";
import type { PluginPipelineEngine } from "@gateway/plugin-engine";
import {
  hasChatToolDelta,
  hasConversationCompletion,
  copyExact,
  encodeSSE,
  parseProviderJson,
  SSEParser,
} from "@gateway/protocol";
import { createTerminalBuffer, STREAM_TERMINAL_BUFFER_BYTES } from "./stream-relay.ts";

type ObjectValue = Record<string, unknown>;
type ContentProtocol = Exclude<Protocol, "responses">;
type Session = ReturnType<PluginPipelineEngine["createStreamSession"]>;
type FinalResult = Awaited<ReturnType<Session["finalize"]>>;
type Render = (text: string) => Uint8Array;
type Lane = { render: Render; end?: number; atomic: boolean };
type Frame = { chunk: Uint8Array; hasText?: boolean };
type Queued =
  | (Frame & { completion: boolean; onCommit: boolean; bytes: number })
  | { lane: Lane; onCommit: boolean };

const MODERATED_SUFFIX_BYTES = 4 * STREAM_TERMINAL_BUFFER_BYTES;

function messagesText(index: number, text: string): Uint8Array {
  return encodeSSE(
    { type: "content_block_delta", index, delta: { type: "text_delta", text } },
    "content_block_delta",
  );
}

function chatDelta(body: ObjectValue, choice: ObjectValue, delta: ObjectValue): Uint8Array {
  const safeChoice: ObjectValue = copyExact(choice, { ...choice, delta, finish_reason: null });
  delete safeChoice.logprobs;
  const packet: ObjectValue = copyExact(body, { ...body, choices: [safeChoice] });
  delete packet.usage;
  return encodeSSE(packet);
}

function withoutGeminiTokenScores(candidate: ObjectValue): ObjectValue {
  const result = copyExact(candidate, { ...candidate });
  delete result.avgLogprobs;
  delete result.logprobsResult;
  return result;
}

function geminiParts(
  body: ObjectValue,
  candidate: ObjectValue,
  content: ObjectValue,
  parts: unknown[],
): Uint8Array {
  const safeCandidate = withoutGeminiTokenScores(candidate);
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

export function createConversationModeration(
  protocol: ContentProtocol,
  openSession: () => Session,
  requestId: string,
  model: string,
) {
  const lanes: Lane[] = [];
  const pending: Queued[] = [];
  const messageLanes = new Map<number, Lane>();
  let session: Session | undefined;
  let tailLane: Lane | undefined;
  let pendingBytes = 0;
  let sourceText = "";
  let sourceBytes = 0;
  let approvedText = "";
  let approvedBytes = 0;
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

  function releaseReady(output: Frame[]): void {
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

  function noticeFrames(): Uint8Array[] {
    if (protocol === "chat") {
      const envelope = identity ?? {
        id: `gen_${requestId.replaceAll("-", "")}`,
        object: "chat.completion.chunk",
        model,
      };
      return [chatDelta(envelope, { index: 0 }, { content: notice })];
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
      const output: Frame[] = [];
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
      const completion = hasConversationCompletion(protocol, body);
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
          if (block.type === "text" && typeof block.text === "string" && block.text.length > 0) {
            publish(
              encodeSSE(
                copyExact(body, {
                  ...body,
                  content_block: copyExact(block, { ...block, text: "" }),
                }),
                event.event,
              ),
            );
            await review(block.text, (approved) => messagesText(index, approved), index);
          } else publish(chunk);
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
      if (protocol === "chat") {
        const choices = Array.isArray(body.choices) ? body.choices : [];
        const choice = optionalObject(choices[0]);
        const delta = optionalObject(choice.delta);
        identity ??= typeof body.id === "string" ? body : undefined;
        const boundary =
          hasChatToolDelta(delta) ||
          (typeof delta.refusal === "string" && delta.refusal.length > 0);
        if (typeof delta.content !== "string") {
          if (completion || terminal || boundary) closeTail();
          publish(chunk, undefined, completion);
        } else {
          const remaining = copyExact(delta, { ...delta });
          delete remaining.content;
          if (remaining.role !== undefined) {
            publish(chatDelta(body, choice, { role: remaining.role }), false);
            delete remaining.role;
          }
          await review(delta.content, (approved) => chatDelta(body, choice, { content: approved }));
          if (completion || terminal || boundary) closeTail();
          if (
            Object.keys(remaining).length ||
            choices.length > 1 ||
            completion ||
            body.usage !== undefined
          ) {
            const stripped: ObjectValue = copyExact(choice, { ...choice, delta: remaining });
            delete stripped.logprobs;
            publish(
              encodeSSE(copyExact(body, { ...body, choices: [stripped, ...choices.slice(1)] })),
              undefined,
              completion,
            );
          }
        }
        return result();
      }

      identity ??= body;
      const candidates = Array.isArray(body.candidates) ? body.candidates : [];
      const candidate = optionalObject(candidates[0]);
      const content = optionalObject(candidate.content);
      const parts = Array.isArray(content.parts) ? content.parts : [];
      const includesText = parts.some((raw) => {
        const part = optionalObject(raw);
        return typeof part.text === "string" && part.thought !== true;
      });
      if (!includesText) {
        if (parts.length || terminal || completion) closeTail();
        publish(chunk, undefined, completion);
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
      if (completion || body.usageMetadata !== undefined || candidates.length > 1) {
        const residual = withoutGeminiTokenScores(candidate);
        delete residual.content;
        publish(
          encodeSSE(
            copyExact(body, {
              ...body,
              candidates: [residual, ...candidates.slice(1)],
            }),
          ),
          undefined,
          completion,
        );
      }
      return result();
    },
    isBlocked(): boolean {
      return session?.isBlocked() ?? false;
    },
    async cancelPending(): Promise<void> {
      await session?.cancelPending();
    },
    async finalize(): Promise<FinalResult> {
      const result = await (session ??= openSession()).finalize();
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
      for (const entry of pending) {
        if ("lane" in entry) {
          const text = readApproved(offset(entry.lane.end!));
          if (text || entry.lane.atomic) result.push(entry.lane.render(text));
        } else {
          if (notice && entry.completion) {
            result.push(...noticeFrames());
            notice = "";
          }
          result.push(entry.chunk);
        }
      }
      if (notice)
        throw new GatewayError(502, "invalid_upstream", "Missing completion for moderated output");
      return result;
    },
  };
}
