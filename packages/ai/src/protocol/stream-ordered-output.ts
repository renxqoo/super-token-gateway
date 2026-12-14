import { ModelError } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { observePlaintext, type PlaintextStats } from "./plaintext.ts";
import { encodeSSE } from "./sse.ts";
import {
  encodeGeminiStreamDelta,
  encodeGeminiStreamTool,
  encodeMessagesStreamDelta,
  encodeMessagesStreamTool,
  encodeMessagesToolStart,
  encodeMessagesToolArguments,
  readMessagesStreamToolArguments,
  type StreamDelta,
  type StreamTool,
} from "./stream-encode.ts";

type PendingDelta = { delta: StreamDelta; bytes: number };
type OrderedFrames = { chunks: Uint8Array[]; hasText: boolean };

export function observeRenderedTool(stats: PlaintextStats, tool: StreamTool) {
  if (!tool.name.trim()) return;
  observePlaintext(stats, tool.name);
  observePlaintext(stats, tool.args);
}

export class OrderedStreamOutput {
  private incoming: PendingDelta[] = [];
  private incompleteTools = new Map<number, "streaming" | "truncated">();
  private messageOpen: { index: number; tool?: StreamTool } | undefined;
  bufferedBytes = 0;

  constructor(
    private readonly source: Protocol,
    private readonly target: "messages" | "gemini",
    private readonly output: PlaintextStats,
    private readonly eagerInputTools?: ReadonlySet<string>,
  ) {}

  emit(
    delta: StreamDelta,
    tools: Map<number, StreamTool> | undefined,
    firstToolDelta: boolean,
  ): Uint8Array[] {
    if (delta.type === "tool") {
      if (!firstToolDelta) {
        if (this.messageOpen?.index !== delta.index) {
          if (
            this.source === "chat" &&
            this.eagerInputTools?.size &&
            this.incoming[0]?.delta.index === delta.index
          )
            return this.flush(tools).chunks;
          return [];
        }
        const opened = this.messageOpen.tool;
        if (opened && (delta.name || (delta.id && delta.id !== opened.id)))
          throw new ModelError(
            502,
            "conversion_loss",
            "Tool identity changed after streaming began",
          );
        if (!delta.text) return [];
        observePlaintext(this.output, delta.text);
        return [encodeMessagesToolArguments(delta.index, delta.text)];
      }
      if (this.source !== "gemini") this.incompleteTools.set(delta.index, "streaming");
    }
    if (this.incompleteTools.size === 0) return this.render(delta, tools);
    const previous = this.incoming.at(-1);
    const merge =
      delta.type !== "tool" &&
      previous?.delta.type === delta.type &&
      previous.delta.index === delta.index;
    const bytes = (delta.type === "tool" ? 0 : Buffer.byteLength(delta.text)) + (merge ? 0 : 32);
    this.bufferedBytes += bytes;
    if (merge) {
      previous.delta.text += delta.text;
      previous.bytes += bytes;
    } else this.incoming.push({ delta, bytes });
    if (delta.type === "tool" && this.incoming.length === 1 && this.eagerInputTools?.size)
      return this.flush(tools).chunks;
    return [];
  }

  truncateTool(index: number | undefined): void {
    if (index !== undefined && this.incompleteTools.has(index))
      this.incompleteTools.set(index, "truncated");
  }

  closeTool(
    index: number | undefined,
    tools: Map<number, StreamTool> | undefined,
    missingItemStatus: boolean,
  ): OrderedFrames {
    if (index === undefined || this.incompleteTools.get(index) !== "streaming")
      return { chunks: [], hasText: false };
    const tool = tools?.get(index);
    if (
      missingItemStatus &&
      this.target === "messages" &&
      tool &&
      !this.eagerInputTools?.has(tool.name)
    ) {
      if (!tool.args.trim()) return { chunks: [], hasText: false };
      try {
        readMessagesStreamToolArguments(tool);
      } catch (error) {
        if (!(error instanceof ModelError)) throw error;
        return { chunks: [], hasText: false };
      }
    }
    this.incompleteTools.delete(index);
    return this.flush(tools);
  }

  finish(tools: Map<number, StreamTool> | undefined, maxTokens: boolean): Uint8Array[] {
    const { chunks } = this.flush(tools, { maxTokens });
    this.incompleteTools.clear();
    this.closeMessageBlock(chunks);
    return chunks;
  }

  private flush(
    tools: Map<number, StreamTool> | undefined,
    terminal?: { maxTokens: boolean },
  ): OrderedFrames {
    const chunks: Uint8Array[] = [];
    let hasText = false;
    let consumed = 0;
    for (const entry of this.incoming) {
      const { delta, bytes } = entry;
      const tool = delta.type === "tool" ? tools?.get(delta.index) : undefined;
      const pending = delta.type === "tool" ? this.incompleteTools.get(delta.index) : undefined;
      const truncated = pending === "truncated" && terminal?.maxTokens === true;
      if (tool && this.target === "messages" && this.eagerInputTools?.has(tool.name)) {
        if (this.messageOpen?.index !== delta.index) {
          if (this.source === "chat" && !terminal && (!tool.id || !tool.args)) break;
          this.closeMessageBlock(chunks);
          chunks.push(encodeMessagesToolStart(delta.index, tool));
          observeRenderedTool(this.output, tool);
          if (tool.args) chunks.push(encodeMessagesToolArguments(delta.index, tool.args));
          this.messageOpen = { index: delta.index, tool };
        }
        if (pending && !terminal) break;
        this.closeMessageBlock(chunks);
      } else {
        if (pending && !terminal) break;
        chunks.push(...this.render(delta, tools, truncated));
      }
      hasText ||= delta.type === "text" && delta.text.length > 0;
      this.bufferedBytes -= bytes;
      consumed++;
    }
    if (consumed > 0) this.incoming = this.incoming.slice(consumed);
    return { chunks, hasText };
  }

  private closeMessageBlock(chunks: Uint8Array[]): void {
    if (this.messageOpen === undefined) return;
    chunks.push(
      encodeSSE(
        { type: "content_block_stop", index: this.messageOpen.index },
        "content_block_stop",
      ),
    );
    this.messageOpen = undefined;
  }

  private render(
    delta: StreamDelta,
    tools: Map<number, StreamTool> | undefined,
    truncated = false,
  ): Uint8Array[] {
    const tool = delta.type === "tool" ? tools!.get(delta.index)! : undefined;
    if (tool) observeRenderedTool(this.output, tool);
    else observePlaintext(this.output, delta.text);
    if (this.target === "gemini")
      return [tool ? encodeGeminiStreamTool(tool) : encodeGeminiStreamDelta(delta)];

    const chunks: Uint8Array[] = [];
    if (this.messageOpen?.index !== delta.index) this.closeMessageBlock(chunks);
    if (tool) chunks.push(...encodeMessagesStreamTool(delta.index, tool, truncated));
    else {
      chunks.push(...encodeMessagesStreamDelta(delta, this.messageOpen === undefined));
      this.messageOpen = { index: delta.index };
    }
    return chunks;
  }
}
