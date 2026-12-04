import { createHash, type Hash } from "node:crypto";
import type { StreamDelta } from "./stream-encode.ts";
import { GatewayError, optionalObject } from "@gateway/contracts";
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
  length: number;
  hash?: Hash;
  spans: TextSpan[];
  refusal: string;
  citations: Map<number, UrlCitation>;
};

type ReasoningKind = "reasoning_summary" | "reasoning";
type ReasoningLane = { kind: ReasoningKind; length: number; hash: Hash };

export class ResponsesStreamContent {
  private readonly lanes = new Map<string, ResponseLane>();
  private readonly reasoningLanes = new Map<number, ReasoningLane>();
  private cursor = 0;
  private retainedBytes = 0;

  constructor(
    private readonly maxBytes: number,
    private readonly allowAnnotations: boolean,
    private readonly thinkingDisplay?: ThinkingDisplay,
  ) {}

  private retain(bytes: number): void {
    this.retainedBytes += bytes;
    if (this.retainedBytes > this.maxBytes)
      throw new GatewayError(502, "conversion_limit", "Responses content metadata exceeds limit");
  }

  private lane(output: number, content: number): ResponseLane {
    if (
      !Number.isSafeInteger(output) ||
      output < 0 ||
      !Number.isSafeInteger(content) ||
      content < 0
    )
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses content index");
    const key = `${output}:${content}`;
    const existing = this.lanes.get(key);
    if (existing) return existing;
    if (!this.allowAnnotations && this.lanes.size >= maxResponsesContentLanes)
      throw new GatewayError(502, "conversion_limit", "Responses content metadata exceeds limit");
    if (this.allowAnnotations) this.retain(64);
    const lane: ResponseLane = { length: 0, spans: [], refusal: "", citations: new Map() };
    this.lanes.set(key, lane);
    return lane;
  }

  observeText(output: number, content: number, text: string): void {
    if (!text) return;
    const lane = this.lane(output, content);
    if (!lane.hash) {
      if (this.allowAnnotations) this.retain(128);
      lane.hash = createHash("sha256");
    }
    lane.hash.update(text, "utf16le");
    let length = 0;
    for (const _ of text) length++;
    if (this.allowAnnotations) {
      const previous = lane.spans.at(-1);
      if (previous && previous.offset + previous.length === this.cursor) previous.length += length;
      else {
        this.retain(24);
        lane.spans.push({ offset: this.cursor, length });
      }
    }
    lane.length += length;
    this.cursor += length;
  }

  consume(
    type: string,
    body: Record<string, unknown>,
    output: number,
    onContent: (delta: StreamDelta) => void,
  ): void {
    const content = Number(body.content_index ?? 0);
    if (type === "response.output_text.done")
      this.textSnapshot(output, content, body.text, onContent);
    else if (type === "response.refusal.delta")
      this.refusal(output, content, body.delta, false, onContent);
    else if (type === "response.refusal.done")
      this.refusal(output, content, body.refusal, true, onContent);
    else if (type === "response.output_text.annotation.added")
      this.citation(output, content, Number(body.annotation_index ?? 0), body.annotation);
    else if (type === "response.content_part.added" || type === "response.content_part.done")
      this.part(optionalObject(body.part), output, content, onContent);
  }

  observeReasoning(output: number, kind: ReasoningKind, value: string): boolean {
    if (!value || (kind === "reasoning" && this.thinkingDisplay === "summarized")) return false;
    if (!Number.isSafeInteger(output) || output < 0)
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses reasoning index");
    let lane = this.reasoningLanes.get(output);
    if (lane && lane.kind !== kind) return false;
    if (!lane) {
      if (this.reasoningLanes.size >= maxResponsesContentLanes)
        throw new GatewayError(
          502,
          "conversion_limit",
          "Responses reasoning metadata exceeds limit",
        );
      lane = { kind, length: 0, hash: createHash("sha256") };
      this.reasoningLanes.set(output, lane);
    }
    lane.hash.update(value, "utf16le");
    lane.length += value.length;
    return true;
  }

  reasoningSnapshot(output: number, item: Record<string, unknown>) {
    const lane = this.reasoningLanes.get(output);
    const summary = Array.isArray(item.summary) ? item.summary : undefined;
    const kind = lane?.kind ?? (summary?.length ? "reasoning_summary" : "reasoning");
    const parts = kind === "reasoning_summary" ? summary : item.content;
    if (!Array.isArray(parts)) return;
    const value = parts
      .map((part) => {
        const { text } = optionalObject(part);
        return typeof text === "string" ? text : "";
      })
      .join("");
    const length = lane?.length ?? 0;
    if (
      lane &&
      (value.length < length ||
        lane.hash.copy().digest("hex") !==
          createHash("sha256").update(value.slice(0, length), "utf16le").digest("hex"))
    )
      throw new GatewayError(502, "conversion_loss", "Responses reasoning changed after streaming");
    const suffix = value.slice(length);
    return this.observeReasoning(output, kind, suffix) ? { kind, suffix } : undefined;
  }

  chatCitations(): ReturnType<typeof chatCitation>[] {
    const citations: ReturnType<typeof chatCitation>[] = [];
    for (const lane of this.lanes.values()) {
      for (const citation of lane.citations.values()) {
        offsetCitation(citation, 0, lane.length);
        let preceding = 0;
        const span = lane.spans.find(({ length }) => {
          if (citation.start_index < preceding + length) return true;
          preceding += length;
          return false;
        });
        if (span && citation.end_index > preceding + span.length)
          throw new GatewayError(
            502,
            "conversion_loss",
            "Chat cannot preserve a split URL citation",
          );
        const offset = span
          ? span.offset - preceding
          : (lane.spans.at(-1)?.offset ?? 0) + (lane.spans.at(-1)?.length ?? 0) - lane.length;
        citations.push(chatCitation(offsetCitation(citation, offset, lane.length)));
      }
    }
    return citations.sort((a, b) => a.url_citation.start_index - b.url_citation.start_index);
  }

  private citation(output: number, content: number, index: number, raw: unknown): void {
    if (!this.allowAnnotations)
      throw new GatewayError(
        502,
        "conversion_loss",
        "Target cannot preserve Responses annotations",
      );
    if (!Number.isSafeInteger(index) || index < 0)
      throw new GatewayError(502, "invalid_upstream", "Invalid Responses annotation index");
    const lane = this.lane(output, content);
    const citation = readUrlCitation(raw);
    const previous = lane.citations.get(index);
    if (previous) {
      if (JSON.stringify(previous) !== JSON.stringify(citation))
        throw new GatewayError(502, "invalid_upstream", "Responses URL citation changed");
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
    onContent: (delta: StreamDelta) => void,
  ): void {
    const value = readUpstreamRefusal(raw);
    if (!value && !snapshot) return;
    const lane = this.lane(output, content);
    if (snapshot && !value.startsWith(lane.refusal))
      throw new GatewayError(502, "conversion_loss", "Responses refusal changed after streaming");
    const suffix = snapshot ? value.slice(lane.refusal.length) : value;
    if (!suffix) return;
    this.retain(Buffer.byteLength(suffix));
    lane.refusal += suffix;
    onContent({ type: "refusal", index: output, text: suffix });
  }

  private textSnapshot(
    output: number,
    content: number,
    value: unknown,
    onContent: (delta: StreamDelta) => void,
  ): void {
    if (typeof value !== "string") return;
    const lane = value ? this.lane(output, content) : this.lanes.get(`${output}:${content}`);
    if (!lane) return;
    let start = 0;
    let remaining = lane.length;
    for (const char of value) {
      if (remaining === 0) break;
      start += char.length;
      remaining--;
    }
    if (
      remaining > 0 ||
      (lane.hash &&
        lane.hash.copy().digest("hex") !==
          createHash("sha256").update(value.slice(0, start), "utf16le").digest("hex"))
    )
      throw new GatewayError(502, "conversion_loss", "Responses text changed after streaming");
    const suffix = value.slice(start);
    if (!suffix) return;
    this.observeText(output, content, suffix);
    onContent({ type: "text", index: output, text: suffix });
  }

  private part(
    part: Record<string, unknown>,
    output: number,
    content: number,
    onContent: (delta: StreamDelta) => void,
  ): void {
    if (part.type === "refusal") {
      this.refusal(output, content, part.refusal, true, onContent);
    } else if (part.type === "output_text") {
      this.textSnapshot(output, content, part.text, onContent);
      if (part.annotations !== undefined && !Array.isArray(part.annotations))
        throw new GatewayError(502, "invalid_upstream", "Invalid Responses annotations");
      if (Array.isArray(part.annotations))
        part.annotations.forEach((citation, index) =>
          this.citation(output, content, index, citation),
        );
    } else {
      throw new GatewayError(502, "conversion_loss", "Unsupported Responses output part");
    }
  }

  message(
    item: Record<string, unknown>,
    output: number,
    onContent: (delta: StreamDelta) => void,
  ): void {
    if (!Array.isArray(item.content))
      throw new GatewayError(502, "conversion_loss", "Invalid Responses message content");
    item.content.forEach((part, content) =>
      this.part(optionalObject(part), output, content, onContent),
    );
  }
}
