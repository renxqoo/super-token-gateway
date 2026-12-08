import { ModelError } from "../values/errors.ts";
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
export type RenderedContent = "text" | "other" | undefined;
type OrderedFrames = { chunks: Uint8Array[]; content: RenderedContent };

export class OrderedStreamOutput {
  private incoming: PendingDelta[] = [];
  private incompleteTools = new Map<number, "streaming" | "truncated">();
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
      if (!toolComplete) this.incompleteTools.set(delta.index, "streaming");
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
      return { chunks: [], content: undefined };
    const tool = tools?.get(index);
    if (
      missingItemStatus &&
      this.target === "messages" &&
      tool &&
      !this.eagerInputTools?.has(tool.name)
    ) {
      if (!tool.args.trim()) return { chunks: [], content: undefined };
      try {
        readMessagesStreamToolArguments(tool);
      } catch (error) {
        if (!(error instanceof ModelError)) throw error;
        return { chunks: [], content: undefined };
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
    let content: RenderedContent;
    let consumed = 0;
    for (const entry of this.incoming) {
      const { delta, bytes } = entry;
      const tool = delta.type === "tool" ? tools?.get(delta.index) : undefined;
      const pending = delta.type === "tool" ? this.incompleteTools.get(delta.index) : undefined;
      const truncated = pending === "truncated" && terminal?.maxTokens === true;
      if (tool && this.target === "messages" && this.eagerInputTools?.has(tool.name)) {
        if (this.messageOpen !== delta.index) {
          this.closeMessageBlock(chunks);
          chunks.push(encodeMessagesToolStart(delta.index, tool));
          content ??= "other";
          if (tool.args) chunks.push(encodeMessagesToolArguments(delta.index, tool.args));
          this.messageOpen = delta.index;
        }
        if (pending && !terminal) break;
        this.closeMessageBlock(chunks);
      } else {
        if (pending && !terminal) break;
        const rendered = this.render(delta, tools, truncated);
        chunks.push(...rendered);
        if (rendered.length) {
          if ((delta.type === "text" || delta.type === "refusal") && delta.text) content = "text";
          else content ??= "other";
        }
      }
      this.bufferedBytes -= bytes;
      consumed++;
    }
    if (consumed > 0) this.incoming = this.incoming.slice(consumed);
    return { chunks, content };
  }

  private closeMessageBlock(chunks: Uint8Array[]): void {
    if (this.messageOpen === undefined) return;
    chunks.push(
      encodeSSE({ type: "content_block_stop", index: this.messageOpen }, "content_block_stop"),
    );
    this.messageOpen = undefined;
  }

  private render(
    delta: StreamDelta,
    tools: Map<number, StreamTool> | undefined,
    truncated = false,
  ): Uint8Array[] {
    const tool = delta.type === "tool" ? tools!.get(delta.index)! : undefined;
    if (this.target === "gemini")
      return [tool ? encodeGeminiStreamTool(tool) : encodeGeminiStreamDelta(delta)];

    const chunks: Uint8Array[] = [];
    if (this.messageOpen !== delta.index) this.closeMessageBlock(chunks);
    if (tool) chunks.push(...encodeMessagesStreamTool(delta.index, tool, truncated));
    else {
      chunks.push(...encodeMessagesStreamDelta(delta, this.messageOpen === undefined));
      this.messageOpen = delta.index;
    }
    return chunks;
  }
}
