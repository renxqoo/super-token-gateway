import { optionalObject, text } from "@gateway/contracts";
import type { Protocol } from "@gateway/kernel";

export type TokenizerSequence = {
  kind: "text" | "refusal" | "reasoning" | "reasoning_summary" | "tool_name" | "tool_arguments";
  index: number;
  part: number;
  text: string;
};

export type ChatFinishEvidence = { index: number; reason: string };

type Sequence = Omit<TokenizerSequence, "text"> & { fragments: string[] };

export class TokenizerOutputCapture {
  private readonly groups = new Map<string, Sequence>();
  private readonly chatFinish = new Map<number, string | null>();
  private length = 0;
  private fragments = 0;
  private overflow = false;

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

export function observeResponsesTextDelta(
  stats: PlaintextStats,
  body: Record<string, unknown>,
  kind: "text" | "refusal" | "reasoning" | "reasoning_summary",
  index: number,
): string {
  const delta = text(body.delta);
  if (!delta) return delta;
  const summaryIndex =
    kind === "reasoning" || kind === "reasoning_summary" ? body.summary_index : undefined;
  observePlaintext(stats, delta, kind, index, Number(summaryIndex ?? body.content_index ?? 0));
  return delta;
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
