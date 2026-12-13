import { createHash, type Hash } from "node:crypto";
import type { StreamDelta } from "./stream-encode.ts";
import { ModelError, optionalObject, text } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import type { PlaintextStats } from "./plaintext.ts";
import { requireResponseText } from "./conversation-text.ts";
import { readUpstreamRefusal } from "./response.ts";
import type { ThinkingDisplay } from "./request.ts";
import {
  chatCitation,
  citationBytes,
  offsetCitation,
  readUrlCitation,
  type UrlCitation,
} from "./response-citations.ts";

const maxResponsesContentLanes = 128;

type TextSpan = { offset: number; length: number };
type ResponseLane = {
  output: number;
  content: number;
  length: number;
  codePoints: number;
  endsWithHighSurrogate: boolean;
  hash?: Hash;
  spans: TextSpan[];
  refusal: string;
  citations: Map<number, UrlCitation>;
};

type ReasoningKind = "reasoning_summary" | "reasoning";
type ReasoningPart = { length: number; hash: Hash };
type ReasoningLane = { kind: ReasoningKind; parts: Map<number, ReasoningPart> };
type OnResponsesContent = (
  delta: StreamDelta,
  part: number,
  kind?: ReasoningKind,
  render?: boolean,
) => void;

export class ResponsesStreamContent {
  private readonly lanes = new Map<string, ResponseLane>();
  private readonly reasoningLanes = new Map<number, ReasoningLane>();
  private reasoningPartCount = 0;
  private cursor = 0;
  private retainedBytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly target: Protocol,
    private readonly observedOutput: PlaintextStats,
    private readonly thinkingDisplay?: ThinkingDisplay,
  ) {}

  private get allowAnnotations() {
    return this.target === "chat";
  }

  private retain(bytes: number): void {
    this.retainedBytes += bytes;
    if (this.retainedBytes > this.maxBytes)
      throw new ModelError(502, "conversion_limit", "Responses content metadata exceeds limit");
  }

  private lane(output: number, content: number): ResponseLane {
    if (
      !Number.isSafeInteger(output) ||
      output < 0 ||
      !Number.isSafeInteger(content) ||
      content < 0
    )
      throw new ModelError(502, "invalid_upstream", "Invalid Responses content index");
    const key = `${output}:${content}`;
    const existing = this.lanes.get(key);
    if (existing) return existing;
    if (!this.allowAnnotations && this.lanes.size >= maxResponsesContentLanes)
      throw new ModelError(502, "conversion_limit", "Responses content metadata exceeds limit");
    if (this.allowAnnotations) this.retain(64);
    const lane: ResponseLane = {
      output,
      content,
      length: 0,
      codePoints: 0,
      endsWithHighSurrogate: false,
      spans: [],
      refusal: "",
      citations: new Map(),
    };
    this.lanes.set(key, lane);
    return lane;
  }

  private observeText(output: number, content: number, text: string): void {
    if (!text) return;
    const lane = this.lane(output, content);
    if (!lane.hash) {
      if (this.allowAnnotations) this.retain(128);
      lane.hash = createHash("sha256");
    }
    lane.hash.update(text, "utf16le");
    lane.length += text.length;
    if (this.allowAnnotations) {
      const previous = lane.spans.at(-1);
      const continuation = lane.endsWithHighSurrogate && (text.charCodeAt(0) & 0xfc00) === 0xdc00;
      if (continuation && previous && previous.offset + previous.length !== this.cursor)
        throw new ModelError(
          502,
          "conversion_loss",
          "Responses Unicode character spans output lanes",
        );
      let length = continuation ? -1 : 0;
      for (const _ of text) length++;
      if (previous && previous.offset + previous.length === this.cursor) previous.length += length;
      else {
        this.retain(24);
        lane.spans.push({ offset: this.cursor, length });
      }
      lane.codePoints += length;
      this.cursor += length;
      lane.endsWithHighSurrogate = (text.charCodeAt(text.length - 1) & 0xfc00) === 0xd800;
    }
  }

  consume(
    type: string,
    body: Record<string, unknown>,
    output: number,
    onContent: OnResponsesContent,
  ): void {
    const content = Number(body.content_index ?? 0);
    if (type === "response.output_text.delta") {
      const value =
        this.target === "responses" ? text(body.delta) : requireResponseText(body.delta);
      if (value) {
        this.observeText(output, content, value);
        onContent({ type: "text", index: output, text: value }, content);
      }
    } else if (type === "response.output_text.done")
      this.textSnapshot(output, content, body.text, onContent);
    else if (type === "response.refusal.delta")
      this.refusal(output, content, body.delta, false, onContent);
    else if (type === "response.refusal.done")
      this.refusal(output, content, body.refusal, true, onContent);
    else if (type === "response.output_text.annotation.added")
      this.citation(output, content, Number(body.annotation_index ?? 0), body.annotation);
    else if (type === "response.content_part.added" || type === "response.content_part.done") {
      const part = optionalObject(body.part);
      if (part.type === "reasoning_text")
        this.reasoningPartSnapshot(output, content, "reasoning", part.text, onContent);
      else this.part(part, output, content, onContent);
    } else if (
      type === "response.reasoning_text.delta" ||
      type === "response.reasoning_summary_text.delta"
    ) {
      const kind = type === "response.reasoning_text.delta" ? "reasoning" : "reasoning_summary";
      const part = kind === "reasoning" ? content : Number(body.summary_index ?? 0);
      const value = text(body.delta);
      if (value) {
        const render = this.observeReasoning(output, part, kind, value);
        onContent({ type: "reasoning", index: output, text: value }, part, kind, render);
      }
    } else if (type === "response.reasoning_text.done")
      this.reasoningPartSnapshot(output, content, "reasoning", body.text, onContent);
    else if (
      type === "response.reasoning_summary_text.done" ||
      type === "response.reasoning_summary_part.added" ||
      type === "response.reasoning_summary_part.done"
    )
      this.reasoningPartSnapshot(
        output,
        Number(body.summary_index ?? 0),
        "reasoning_summary",
        type === "response.reasoning_summary_text.done"
          ? body.text
          : optionalObject(body.part).text,
        onContent,
      );
  }

  private observeReasoning(output: number, part: number, kind: ReasoningKind, value: string) {
    if (kind === "reasoning" && this.thinkingDisplay === "summarized") return false;
    if (!Number.isSafeInteger(output) || output < 0 || !Number.isSafeInteger(part) || part < 0)
      throw new ModelError(502, "invalid_upstream", "Invalid Responses reasoning index");
    let lane = this.reasoningLanes.get(output);
    if (lane && lane.kind !== kind) return false;
    if (!lane) {
      lane = { kind, parts: new Map() };
      this.reasoningLanes.set(output, lane);
    }
    let current = lane.parts.get(part);
    if (!current) {
      if (++this.reasoningPartCount > maxResponsesContentLanes)
        throw new ModelError(502, "conversion_limit", "Responses reasoning metadata exceeds limit");
      current = { length: 0, hash: createHash("sha256") };
      lane.parts.set(part, current);
    }
    current.hash.update(value, "utf16le");
    current.length += value.length;
    return true;
  }

  private reasoningPartSnapshot(
    output: number,
    index: number,
    kind: ReasoningKind,
    value: unknown,
    onContent: OnResponsesContent,
  ): void {
    if (typeof value !== "string") return;
    const lane = this.reasoningLanes.get(output);
    if (lane && lane.kind !== kind) return;
    const previous = lane?.parts.get(index);
    const length = previous?.length ?? 0;
    if (
      previous &&
      (value.length < length ||
        previous.hash.copy().digest("hex") !==
          createHash("sha256").update(value.slice(0, length), "utf16le").digest("hex"))
    )
      throw new ModelError(502, "conversion_loss", "Responses reasoning changed after streaming");
    const suffix = value.slice(length);
    if (suffix && this.observeReasoning(output, index, kind, suffix))
      onContent({ type: "reasoning", index: output, text: suffix }, index, kind);
  }

  reasoningSnapshot(
    output: number,
    item: Record<string, unknown>,
    onContent: OnResponsesContent,
  ): void {
    const lane = this.reasoningLanes.get(output);
    const summary = Array.isArray(item.summary) ? item.summary : undefined;
    const kind = lane?.kind ?? (summary?.length ? "reasoning_summary" : "reasoning");
    const parts = kind === "reasoning_summary" ? summary : item.content;
    if (Array.isArray(parts))
      parts.forEach((part, index) =>
        this.reasoningPartSnapshot(output, index, kind, optionalObject(part).text, onContent),
      );
  }

  chatCitations(): ReturnType<typeof chatCitation>[] {
    const citations: ReturnType<typeof chatCitation>[] = [];
    for (const lane of this.lanes.values()) {
      for (const citation of lane.citations.values()) {
        offsetCitation(citation, 0, lane.codePoints);
        let preceding = 0;
        const span = lane.spans.find(({ length }) => {
          if (citation.start_index < preceding + length) return true;
          preceding += length;
          return false;
        });
        if (span && citation.end_index > preceding + span.length)
          throw new ModelError(502, "conversion_loss", "Chat cannot preserve a split URL citation");
        const offset = span
          ? span.offset - preceding
          : (lane.spans.at(-1)?.offset ?? 0) + (lane.spans.at(-1)?.length ?? 0) - lane.codePoints;
        citations.push(chatCitation(offsetCitation(citation, offset, lane.codePoints)));
      }
    }
    return citations.sort((a, b) => a.url_citation.start_index - b.url_citation.start_index);
  }

  private citation(output: number, content: number, index: number, raw: unknown): void {
    if (this.target === "responses") return;
    if (!this.allowAnnotations)
      throw new ModelError(502, "conversion_loss", "Target cannot preserve Responses annotations");
    if (!Number.isSafeInteger(index) || index < 0)
      throw new ModelError(502, "invalid_upstream", "Invalid Responses annotation index");
    const lane = this.lane(output, content);
    const citation = readUrlCitation(raw);
    const previous = lane.citations.get(index);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(citation))
        throw new ModelError(502, "invalid_upstream", "Responses URL citation changed");
      return;
    }
    this.retain(citationBytes(citation));
    lane.citations.set(index, citation);
  }

  private refusal(
    output: number,
    content: number,
    raw: unknown,
    snapshot: boolean,
    onContent: OnResponsesContent,
  ): void {
    const value = readUpstreamRefusal(raw);
    if (!value && !snapshot) return;
    const lane = this.lane(output, content);
    if (snapshot && !value.startsWith(lane.refusal))
      throw new ModelError(502, "conversion_loss", "Responses refusal changed after streaming");
    const suffix = snapshot ? value.slice(lane.refusal.length) : value;
    if (!suffix) return;
    this.retain(Buffer.byteLength(suffix));
    lane.refusal += suffix;
    onContent({ type: "refusal", index: output, text: suffix }, content);
  }

  private textSnapshot(
    output: number,
    content: number,
    value: unknown,
    onContent: OnResponsesContent,
  ): void {
    if (typeof value !== "string") {
      if (this.target !== "responses" && value !== undefined) requireResponseText(value);
      return;
    }
    const lane = value ? this.lane(output, content) : this.lanes.get(`${output}:${content}`);
    if (!lane) return;
    const start = lane.length;
    if (
      value.length < start ||
      (lane.hash &&
        lane.hash.copy().digest("hex") !==
          createHash("sha256").update(value.slice(0, start), "utf16le").digest("hex"))
    )
      throw new ModelError(502, "conversion_loss", "Responses text changed after streaming");
    const suffix = value.slice(start);
    if (!suffix) return;
    this.observeText(output, content, suffix);
    onContent({ type: "text", index: output, text: suffix }, content);
  }

  private part(
    part: Record<string, unknown>,
    output: number,
    content: number,
    onContent: OnResponsesContent,
  ): void {
    if (part.type === "refusal") {
      this.refusal(output, content, part.refusal, true, onContent);
    } else if (part.type === "output_text") {
      this.textSnapshot(output, content, part.text, onContent);
      if (this.target === "responses") return;
      if (part.annotations !== undefined && !Array.isArray(part.annotations))
        throw new ModelError(502, "invalid_upstream", "Invalid Responses annotations");
      if (Array.isArray(part.annotations))
        part.annotations.forEach((citation, index) =>
          this.citation(output, content, index, citation),
        );
    } else if (this.target === "responses") {
      this.observedOutput.capture?.invalidate();
    } else {
      throw new ModelError(502, "conversion_loss", "Unsupported Responses output part");
    }
  }

  message(item: Record<string, unknown>, output: number, onContent: OnResponsesContent): void {
    if (!Array.isArray(item.content))
      throw new ModelError(502, "conversion_loss", "Invalid Responses message content");
    item.content.forEach((part, content) =>
      this.part(optionalObject(part), output, content, onContent),
    );
  }

  assertSnapshotIncludes(items: readonly unknown[]): void {
    const missing = () =>
      new ModelError(502, "conversion_loss", "Responses terminal snapshot omitted stream output");
    for (const lane of this.lanes.values()) {
      const item = optionalObject(items[lane.output]);
      const part = Array.isArray(item.content) ? optionalObject(item.content[lane.content]) : {};
      if (
        item.type !== "message" ||
        (lane.hash && (part.type !== "output_text" || typeof part.text !== "string")) ||
        (lane.refusal && (part.type !== "refusal" || typeof part.refusal !== "string")) ||
        (lane.citations.size > 0 && part.type !== "output_text")
      )
        throw missing();
    }
    for (const [index, lane] of this.reasoningLanes) {
      const item = optionalObject(items[index]);
      const parts = lane.kind === "reasoning_summary" ? item.summary : item.content;
      if (item.type !== "reasoning" || !Array.isArray(parts)) throw missing();
      for (const part of lane.parts.keys()) {
        if (typeof optionalObject(parts[part]).text !== "string") throw missing();
      }
    }
  }
}
