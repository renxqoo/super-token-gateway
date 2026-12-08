import { ModelError } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { encodeSSE } from "./sse.ts";
import { citationBytes, type chatCitation, type UrlCitation } from "./response-citations.ts";
import { OrderedStreamOutput, type RenderedContent } from "./stream-ordered-output.ts";
import { newCallId, type Completion } from "./response.ts";
import type { StreamUsage } from "./stream-usage.ts";
import {
  encodeChatStreamChunk,
  encodeChatStreamDelta,
  encodeResponsesStreamDelta,
  encodeStreamComplete,
  encodeStreamStart,
  type StreamDelta,
} from "./stream-encode.ts";

type ConvertedTool = { id: string; name: string; args: string };

export type ClosedStreamBlock = { index: number; untracked: boolean };

export class StreamConverter {
  finish: Completion["finish"] = "stop";
  private started = false;
  private sequence = 0;
  private tools: Map<number, ConvertedTool> | undefined;
  private textBlocks: Map<number, string> | undefined;
  private reasoningBlocks: Map<number, string> | undefined;
  private refusalBlocks: Map<number, string> | undefined;
  private responseCitations: UrlCitation[] | undefined;
  private openBlocks: Set<number> | undefined;
  private accumulatedBytes = 0;
  private targetIndices: Map<string, number> | undefined;
  private nextTargetIndex = 0;
  private deferredResponseToolCount = 0;
  private lastInputBlock: string | undefined;
  private orderedOutput: OrderedStreamOutput | undefined;
  private streamIdentity: Parameters<typeof encodeChatStreamChunk>[0] | undefined;

  constructor(
    private readonly source: Protocol,
    private readonly target: Protocol,
    private readonly model: string,
    private readonly metering: StreamUsage,
    private readonly maxAggregate: number,
    private readonly eagerInputTools: ReadonlySet<string> | undefined,
    private readonly includeChatUsage: boolean,
  ) {}

  private get identity() {
    return (this.streamIdentity ??= {
      id: `gen_${crypto.randomUUID()}`,
      model: this.model,
      created: Math.floor(Date.now() / 1000),
      includeChatUsage: this.includeChatUsage,
    });
  }

  renderedTool(sourceIndex: number): ConvertedTool | undefined {
    const targetIndex = this.targetIndices?.get(`tool:${sourceIndex}`);
    return targetIndex === undefined ? undefined : this.tools?.get(targetIndex);
  }

  hasTool(sourceIndex: number): boolean {
    return this.targetIndices?.has(`tool:${sourceIndex}`) === true;
  }

  retainCitation(citation: UrlCitation): void {
    this.retainBytes(citationBytes(citation));
    (this.responseCitations ??= []).push(citation);
  }

  render(
    chunks: Uint8Array[],
    deltas: readonly StreamDelta[] | undefined,
    truncatedTools: readonly number[] | undefined,
    closedBlock: ClosedStreamBlock | undefined,
  ): RenderedContent {
    let content: RenderedContent;
    if (!this.started) chunks.push(...this.start());
    if (deltas)
      for (const delta of deltas) {
        const rendered = this.delta(delta);
        chunks.push(...rendered);
        if (rendered.length) {
          if ((delta.type === "text" || delta.type === "refusal") && delta.text) content = "text";
          else content ??= "other";
        }
      }
    if (truncatedTools)
      for (const index of truncatedTools)
        this.orderedOutput?.truncateTool(this.targetIndices?.get(`tool:${index}`));
    if (this.orderedOutput && closedBlock) {
      const ready = this.orderedOutput.closeTool(
        this.targetIndices?.get(`tool:${closedBlock.index}`),
        this.tools,
        closedBlock.untracked,
      );
      chunks.push(...ready.chunks);
      if (ready.content === "text") content = "text";
      else content ??= ready.content;
    }
    return content;
  }

  complete(
    usage: Parameters<typeof encodeStreamComplete>[0]["usage"],
    chatCitations: () => ReturnType<typeof chatCitation>[] | undefined,
  ): Uint8Array[] {
    const chunks: Uint8Array[] = [];
    if (!this.started) chunks.push(...this.start());
    if (this.deferredResponseToolCount > 0 && this.tools) {
      const deferred = [...this.tools.entries()].sort((a, b) => b[0] - a[0]);
      this.tools = new Map();
      for (const [, tool] of deferred) {
        const index = this.nextTargetIndex++;
        this.tools.set(index, { ...tool, id: tool.id || newCallId() });
        (this.openBlocks ??= new Set()).add(index);
      }
      this.deferredResponseToolCount = 0;
    }
    if (this.orderedOutput)
      chunks.push(...this.orderedOutput.finish(this.tools, this.finish === "length"));
    const annotations = this.target === "chat" ? chatCitations() : undefined;
    if (annotations?.length) chunks.push(encodeChatStreamChunk(this.identity, { annotations }));
    chunks.push(
      ...encodeStreamComplete({
        ...this.identity,
        target: this.target,
        finish: this.tools?.size && this.finish === "stop" ? "tool_calls" : this.finish,
        usage,
        nextEvent: (type, body) => this.event(type, body),
        bufferResponseTools: this.source === "chat",
        openBlocks: this.openBlocks,
        tools: this.tools,
        textBlocks: this.textBlocks,
        reasoningBlocks: this.reasoningBlocks,
        refusalBlocks: this.refusalBlocks,
        responseCitations: this.responseCitations,
      }),
    );
    return chunks;
  }

  private event(type: string, body: Record<string, unknown>): Uint8Array {
    return encodeSSE({ type, sequence_number: this.sequence++, ...body }, type);
  }

  private start(): Uint8Array[] {
    this.started = true;
    return encodeStreamStart({
      ...this.identity,
      target: this.target,
      finish: this.finish,
      usage: this.metering.usage,
      nextEvent: (type, body) => this.event(type, body),
    });
  }

  private retainBytes(bytes: number): void {
    if ((this.accumulatedBytes += bytes) > this.maxAggregate)
      throw new ModelError(502, "conversion_limit", "Converted response aggregate exceeds limit");
  }

  private delta(delta: StreamDelta): Uint8Array[] {
    if (this.target === "chat" && delta.type !== "tool")
      return [encodeChatStreamDelta(this.identity, delta, false, undefined)];
    const ordered =
      this.target === "messages" || this.target === "gemini"
        ? (this.orderedOutput ??= new OrderedStreamOutput(this.target, this.eagerInputTools))
        : undefined;
    const deferTool =
      this.source === "chat" && this.target === "responses" && delta.type === "tool";
    const sourceIndex = `${delta.type}:${delta.index}`;
    const targetIndices = (this.targetIndices ??= new Map());
    let targetIndex = targetIndices.get(sourceIndex);
    const firstSourceBlock = targetIndex === undefined;
    const positionalBlocks =
      this.target === "messages" || (this.target === "responses" && this.source !== "chat");
    if (
      targetIndex === undefined ||
      (positionalBlocks && delta.type !== "tool" && this.lastInputBlock !== sourceIndex)
    ) {
      if (deferTool) {
        this.deferredResponseToolCount++;
        targetIndex = -(delta.index + 1);
      } else {
        targetIndex = this.nextTargetIndex++;
      }
      targetIndices.set(sourceIndex, targetIndex);
    }
    if (positionalBlocks && (delta.type !== "tool" || firstSourceBlock))
      this.lastInputBlock = sourceIndex;
    delta = { ...delta, index: targetIndex };
    if (this.nextTargetIndex + this.deferredResponseToolCount > 128)
      throw new ModelError(502, "invalid_upstream", "Stream block index is out of range");
    if (this.target === "responses" || delta.type === "tool") {
      this.retainBytes(Buffer.byteLength(delta.text));
      if (delta.type === "tool") {
        if (delta.name) this.retainBytes(Buffer.byteLength(delta.name));
        if (delta.id) this.retainBytes(Buffer.byteLength(delta.id));
      }
    }
    if (delta.type === "tool") {
      const tools = (this.tools ??= new Map());
      const previous = tools.get(delta.index);
      const tool = {
        id: delta.id ?? previous?.id ?? (deferTool ? "" : newCallId()),
        name: (previous?.name ?? "") + (delta.name ?? ""),
        args: (previous?.args ?? "") + delta.text,
      };
      tools.set(delta.index, tool);
    }
    if (this.target === "responses" && delta.type !== "tool") {
      const blocks =
        delta.type === "text"
          ? (this.textBlocks ??= new Map())
          : delta.type === "refusal"
            ? (this.refusalBlocks ??= new Map())
            : (this.reasoningBlocks ??= new Map());
      blocks.set(delta.index, (blocks.get(delta.index) ?? "") + delta.text);
    }
    if (deferTool) return [];
    if (ordered) {
      const rendered = ordered.emit(delta, this.tools, firstSourceBlock, this.source === "gemini");
      if (this.accumulatedBytes + ordered.bufferedBytes > this.maxAggregate)
        throw new ModelError(502, "conversion_limit", "Converted response aggregate exceeds limit");
      return rendered;
    }
    const openBlocks = (this.openBlocks ??= new Set());
    const first = !openBlocks.has(delta.index);
    openBlocks.add(delta.index);
    const tool = this.tools?.get(delta.index);
    if (this.target === "chat")
      return [encodeChatStreamDelta(this.identity, delta, first, tool?.id)];
    return encodeResponsesStreamDelta(delta, first, tool, (type, body) => this.event(type, body));
  }
}
