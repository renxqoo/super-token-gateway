import { optionalObject } from "../values/errors.ts";
import type { Protocol } from "../values/vocabulary.ts";
import { readChatReasoning } from "./conversation-text.ts";
import { stringifyExact } from "./json.ts";

export type TokenizerSequence = {
  kind: "text" | "refusal" | "reasoning" | "reasoning_summary" | "tool_name" | "tool_arguments";
  index: number;
  part: number;
  text: string;
};

export type ChatFinishEvidence = { index: number; reason: string };

type Sequence = Omit<TokenizerSequence, "text"> & { fragments: string[] };

export function isPlainChatMessage(message: Record<string, unknown>) {
  for (const key in message) {
    if (!Object.hasOwn(message, key)) continue;
    const value = message[key];
    if (!(
      (key === "role" && value === "assistant") ||
      (key === "content" && (value === null || typeof value === "string")) ||
      (key === "refusal" && value === null)
    )) {
      return false;
    }
  }
  return true;
}

export class TokenizerOutputCapture {
  private readonly groups = new Map<string, Sequence>();
  private readonly chatFinish = new Map<number, string | null>();
  private length = 0;
  private fragments = 0;
  private overflow = false;
  private plainChat = true;

  disallowPlainChat() {
    this.plainChat = false;
  }

  observeChatFields(message: Record<string, unknown>) {
    if (!this.plainChat) return;
    this.plainChat = isPlainChatMessage(message);
  }

  get isPlainChat() {
    return this.plainChat && !this.overflow;
  }

  constructor(private readonly protocol?: Protocol) {}

  observe(value: string, kind: TokenizerSequence["kind"], index: number, part: number): void {
    if (this.overflow) return;
    const key = `${kind}:${index}:${part}`;
    let group = this.groups.get(key);
    this.length += value.length;
    this.fragments++;
    if (
      this.chatFinish.has(index) ||
      (this.protocol === "chat" && kind === "reasoning" && this.groups.has(`text:${index}:0`)) ||
      this.length > 128 * 1024 ||
      this.fragments > 4096 ||
      (!group && this.groups.size >= 128) ||
      !Number.isSafeInteger(index) ||
      index < 0 ||
      !Number.isSafeInteger(part) ||
      part < 0
    ) {
      this.invalidate();
      return;
    }
    if (!group) {
      group = { kind, index, part, fragments: [] };
      this.groups.set(key, group);
    }
    group.fragments.push(value);
  }

  observeChatFinish(index: number, reason: unknown): void {
    if (
      this.overflow ||
      typeof reason !== "string" ||
      reason.length === 0 ||
      reason.length > 80 ||
      (!this.chatFinish.has(index) && this.chatFinish.size >= 128)
    )
      return;
    const previous = this.chatFinish.get(index);
    this.chatFinish.set(index, previous === undefined || previous === reason ? reason : null);
  }

  chatFinishReasons(): ChatFinishEvidence[] {
    if (this.overflow) return [];
    return [...this.chatFinish].flatMap(([index, reason]) =>
      reason === null ? [] : [{ index, reason }],
    );
  }

  invalidate(): void {
    this.overflow = true;
    this.groups.clear();
    this.chatFinish.clear();
  }

  output(): TokenizerSequence[] | undefined {
    if (this.overflow) return undefined;
    return [...this.groups.values()].map(({ fragments, ...group }) => ({
      ...group,
      text: fragments.join(""),
    }));
  }
}

export type PlaintextStats = {
  asciiChars: number;
  nonAsciiChars: number;
  chunks: number;
  capture?: TokenizerOutputCapture;
};

export function observePlaintext(
  stats: PlaintextStats,
  value: string,
  kind: TokenizerSequence["kind"] = "text",
  index = 0,
  part = 0,
): void {
  if (!value.length) return;
  stats.capture?.observe(value, kind, index, part);
  stats.chunks++;
  for (let i = 0; i < value.length; i++) {
    if (value.charCodeAt(i) <= 0x7f) stats.asciiChars++;
    else stats.nonAsciiChars++;
  }
}

export function estimateTokensFromPlaintext(asciiChars: number, nonAsciiChars: number): number {
  return Math.max(1, Math.ceil(asciiChars / 4 + nonAsciiChars));
}

export function observeUnaryPlaintext(
  stats: PlaintextStats,
  protocol: Protocol,
  body: Record<string, unknown>,
  reasoningPath?: readonly string[],
): boolean {
  const observeCall = (name: unknown, args: unknown, index: number, part: number) => {
    if (typeof name !== "string" || !name || typeof args !== "string") return false;
    observeToolPlaintext(stats, { name, arguments: args }, index, part);
    return true;
  };
  const observeTextParts = (parts: unknown, type: string | null, index: number) =>
    Array.isArray(parts) &&
    parts.every((value, partIndex) => {
      const part = optionalObject(value);
      if (protocol === "messages") {
        if (part.type === "tool_use")
          return observeCall(part.name, stringifyExact(part.input ?? {}), index, partIndex);
        if (part.type === "thinking" && typeof part.thinking === "string") {
          observePlaintext(stats, part.thinking, "reasoning", index, partIndex);
          return true;
        }
      }
      if (
        protocol === "gemini" &&
        (part.inlineData || part.inline_data || part.fileData || part.file_data)
      )
        return false;
      if (protocol === "gemini" && part.functionCall) {
        const call = optionalObject(part.functionCall);
        return observeCall(call.name, stringifyExact(call.args ?? {}), index, partIndex);
      }
      if (protocol === "gemini" && part.thought === true && typeof part.text === "string") {
        observePlaintext(stats, part.text, "reasoning", index, partIndex);
        return true;
      }
      if (
        typeof part.text !== "string" ||
        (type !== null ? part.type !== type : Object.keys(part).some((key) => key !== "text"))
      )
        return false;
      observePlaintext(stats, part.text, "text", index, protocol === "chat" ? 0 : partIndex);
      return true;
    });
  if (protocol === "messages") return observeTextParts(body.content, "text", 0);
  if (protocol === "responses")
    return (
      Array.isArray(body.output) &&
      body.output.every((raw, index) => {
        const message = optionalObject(raw);
        if (message.type === "function_call")
          return observeCall(message.name, message.arguments, index, 0);
        return (
          message.type === "message" && observeTextParts(message.content, "output_text", index)
        );
      })
    );
  if (protocol === "gemini")
    return (
      Array.isArray(body.candidates) &&
      body.candidates.length === 1 &&
      body.candidates.every((raw, index) => {
        const candidate = optionalObject(raw);
        return (
          (candidate.index === undefined || candidate.index === index) &&
          observeTextParts(optionalObject(candidate.content).parts, null, index)
        );
      })
    );
  return (
    Array.isArray(body.choices) &&
    body.choices.length === 1 &&
    body.choices.every((raw, index) => {
      const choice = optionalObject(raw);
      if (choice.index !== undefined && choice.index !== index) return false;
      const message = optionalObject(choice.message);
      stats.capture?.observeChatFields(message);
      if (message.audio) return false;
      const reasoning =
        readChatReasoning(message, reasoningPath) ?? message.reasoning_content ?? message.reasoning;
      if (reasoning !== undefined && reasoning !== null && typeof reasoning !== "string")
        return false;
      if (typeof reasoning === "string") observePlaintext(stats, reasoning, "reasoning", index);
      if (typeof message.refusal === "string")
        observePlaintext(stats, message.refusal, "refusal", index);
      if (typeof message.content === "string")
        observePlaintext(stats, message.content, "text", index);
      else if (
        message.content !== null &&
        message.content !== undefined &&
        !observeTextParts(message.content, "text", index)
      )
        return false;
      if (message.function_call) {
        const fn = optionalObject(message.function_call);
        if (!observeCall(fn.name, fn.arguments, index, 0)) return false;
      }
      if (
        message.tool_calls &&
        (!Array.isArray(message.tool_calls) ||
          !message.tool_calls.every((value, part) => {
            const call = optionalObject(value);
            const fn = optionalObject(call.function);
            return call.type === "function" && observeCall(fn.name, fn.arguments, index, part);
          }))
      )
        return false;
      stats.capture?.observeChatFinish(index, choice.finish_reason);
      return true;
    })
  );
}

export function observeChatContent(stats: PlaintextStats, content: unknown, index = 0): boolean {
  const initialChunks = stats.chunks;
  if (typeof content === "string") observePlaintext(stats, content, "text", index);
  else if (Array.isArray(content))
    for (const raw of content) {
      const part = optionalObject(raw);
      if (part.type === "text" && typeof part.text === "string")
        observePlaintext(stats, part.text, "text", index);
      else stats.capture?.invalidate();
    }
  return stats.chunks !== initialChunks;
}

export function observeToolPlaintext(
  stats: PlaintextStats,
  fn: Record<string, unknown>,
  index: number,
  part: number,
): void {
  if (typeof fn.name === "string") observePlaintext(stats, fn.name, "tool_name", index, part);
  if (typeof fn.arguments === "string")
    observePlaintext(stats, fn.arguments, "tool_arguments", index, part);
}

export function observeCompletionsPlaintext(
  stats: PlaintextStats,
  chunk: Record<string, unknown>,
): void {
  if (!Array.isArray(chunk.choices)) return;
  for (const choice of chunk.choices) {
    const { text } = optionalObject(choice);
    if (typeof text === "string") observePlaintext(stats, text);
  }
}
