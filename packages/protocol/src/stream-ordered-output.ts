import { encodeSSE } from "./sse.ts";
import {
  encodeGeminiStreamDelta,
  encodeGeminiStreamTool,
  encodeMessagesStreamDelta,
  encodeMessagesStreamTool,
  encodeMessagesToolStart,
  encodeMessagesToolArguments,
  type StreamDelta,
  type StreamTool,
} from "./stream-encode.ts";

type PendingDelta = { delta: StreamDelta; bytes: number };
type OrderedFrames = { chunks: Uint8Array[]; hasText: boolean };

export class OrderedStreamOutput {
  private incoming: PendingDelta[] = [];
  private incompleteTools = new Set<number>();
  private messageOpen: number | undefined;
  bufferedBytes = 0;

  constructor(
    private readonly target: "messages" | "gemini",
    private readonly eagerInputTools?: ReadonlySet<string>,
  ) {}

  emit(
    delta: StreamDelta,
    tools: Map<number, StreamTool> | undefined,
    firstToolDelta: boolean,
    toolComplete: boolean,
  ): Uint8Array[] {
    if (delta.type === "tool") {
      if (!firstToolDelta) {
        return this.messageOpen === delta.index && delta.text
          ? [encodeMessagesToolArguments(delta.index, delta.text)]
          : [];
      }
      if (!toolComplete) this.incompleteTools.add(delta.index);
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

  closeTool(index: number | undefined, tools: Map<number, StreamTool> | undefined): OrderedFrames {
    if (index === undefined || !this.incompleteTools.delete(index))
      return { chunks: [], hasText: false };
    return this.flush(tools);
  }

  finish(tools: Map<number, StreamTool> | undefined): Uint8Array[] {
    this.incompleteTools.clear();
    const { chunks } = this.flush(tools);
    this.closeMessageBlock(chunks);
    return chunks;
  }

  private flush(tools: Map<number, StreamTool> | undefined): OrderedFrames {
    const chunks: Uint8Array[] = [];
    let hasText = false;
    let consumed = 0;
    for (const entry of this.incoming) {
      const { delta, bytes } = entry;
      const tool = delta.type === "tool" ? tools?.get(delta.index) : undefined;
      if (tool && this.target === "messages" && this.eagerInputTools?.has(tool.name)) {
        if (this.messageOpen !== delta.index) {
          this.closeMessageBlock(chunks);
          chunks.push(encodeMessagesToolStart(delta.index, tool));
          if (tool.args) chunks.push(encodeMessagesToolArguments(delta.index, tool.args));
          this.messageOpen = delta.index;
        }
        if (this.incompleteTools.has(delta.index)) break;
        this.closeMessageBlock(chunks);
      } else {
        if (delta.type === "tool" && this.incompleteTools.has(delta.index)) break;
        chunks.push(...this.render(delta, tools));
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
      encodeSSE({ type: "content_block_stop", index: this.messageOpen }, "content_block_stop"),
    );
    this.messageOpen = undefined;
  }

  private render(delta: StreamDelta, tools: Map<number, StreamTool> | undefined): Uint8Array[] {
    const tool = delta.type === "tool" ? tools!.get(delta.index)! : undefined;
    if (this.target === "gemini")
      return [tool ? encodeGeminiStreamTool(tool) : encodeGeminiStreamDelta(delta)];

    const chunks: Uint8Array[] = [];
    if (this.messageOpen !== delta.index) this.closeMessageBlock(chunks);
    if (tool) chunks.push(...encodeMessagesStreamTool(delta.index, tool));
    else {
      chunks.push(...encodeMessagesStreamDelta(delta, this.messageOpen === undefined));
      this.messageOpen = delta.index;
    }
    return chunks;
  }
}
