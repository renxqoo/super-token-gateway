import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Protocol, Usage, UsageCachePartition, UsageDialect } from "@gateway/kernel";
import {
  extractStreamUsage,
  extractUsage,
  hasPositivePromptCache,
  readUsageQuantity,
} from "./usage.ts";

const FINAL_USAGE_FRAME = { finalUsageFrame: true } as const;
const FINAL_OUTPUT_FRAME = { finalUsageFrame: true, finalOutputUsageFrame: true } as const;
const INLINE_CHAT_USAGE_FRAME = { inlineChatUsageFrame: true } as const;

export class StreamUsage {
  usage: Usage | undefined;
  outputUsageFinality: "explicit" | "inline" | undefined;
  private lastReportedOutput: string | undefined;
  private inlineChatOutputUsage: string | undefined;
  private geminiThoughtUsagePending = false;
  private pendingFinalCandidates: string | undefined;
  private pendingGeminiTotal: string | undefined;
  private geminiTotalConflict = false;
  private chatCompletedMask = 0;
  private chatCompletedCount = 0;
  private chatCompleted: Set<number> | undefined;
  private usageFailed = false;

  get failed(): boolean {
    return this.usageFailed || this.geminiTotalConflict;
  }

  assertFinalUsage(): void {
    if (this.geminiTotalConflict)
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Gemini cumulative usage disagrees with total",
      );
  }

  readonly expectedCandidates: number;

  constructor(
    private readonly source: Protocol,
    private readonly kind: UsageDialect,
    private readonly options: {
      expectedCandidates?: number;
      cachePartition?: UsageCachePartition | undefined;
    },
  ) {
    this.expectedCandidates = options.expectedCandidates ?? 1;
  }

  get allChatChoicesFinished(): boolean {
    return this.source === "chat" && this.chatCompletedCount === this.expectedCandidates;
  }

  finishChat(chunks: number, hasExplicitAliasedOutput: boolean): void {
    if (!this.allChatChoicesFinished) {
      this.usageFailed = true;
      throw new GatewayError(
        502,
        "stream_truncated",
        "Provider did not finish every requested choice",
      );
    }
    if (
      !this.outputUsageFinality &&
      !hasExplicitAliasedOutput &&
      this.inlineChatOutputUsage !== undefined
    )
      this.confirmFinalOutput(this.inlineChatOutputUsage, chunks, "inline");
  }

  resetOutput(addsThought: boolean): void {
    this.outputUsageFinality = undefined;
    this.inlineChatOutputUsage = undefined;
    this.pendingFinalCandidates = undefined;
    this.pendingGeminiTotal = undefined;
    this.geminiTotalConflict = false;
    if (this.kind === "gemini" && addsThought) this.geminiThoughtUsagePending = true;
    if (!this.usage) return;
    delete this.usage.output_tokens;
    if (this.kind !== "gemini") delete this.usage.reasoning_tokens;
  }

  consume(
    body: Record<string, unknown>,
    event: {
      terminal: boolean;
      messageStopUsage: boolean;
      ignoreOutputUsage: boolean;
      outputChunks: number;
      reportChatOutputSample: boolean;
    },
  ):
    | {
        finalUsageFrame?: true;
        finalOutputUsageFrame?: true;
        inlineChatUsageFrame?: true;
        chatOutputSample?: string;
      }
    | undefined {
    const { payload, usage: reported } = extractStreamUsage(
      body,
      this.source,
      this.kind,
      this.usage,
      this.options.cachePartition,
    );
    if (event.ignoreOutputUsage && reported) {
      delete reported.output_tokens;
      delete reported.reasoning_tokens;
    }
    const choices = Array.isArray(body.choices) ? body.choices : undefined;
    const inlineChatUsageFrame = this.allChatChoicesFinished && Boolean(choices?.length);
    const finalUsageFrame =
      event.terminal ||
      event.messageStopUsage ||
      (this.allChatChoicesFinished && choices?.length === 0);
    const hasFinalUsage = finalUsageFrame || inlineChatUsageFrame;
    const fresh =
      hasFinalUsage || event.reportChatOutputSample
        ? extractUsage(payload, this.kind, undefined, this.options.cachePartition)
        : undefined;
    const confirmsOutput = this.observeUsage(
      reported,
      payload,
      hasFinalUsage ? fresh : undefined,
      finalUsageFrame,
      event.outputChunks,
      inlineChatUsageFrame,
    );
    const frame = finalUsageFrame
      ? confirmsOutput
        ? FINAL_OUTPUT_FRAME
        : FINAL_USAGE_FRAME
      : inlineChatUsageFrame
        ? INLINE_CHAT_USAGE_FRAME
        : undefined;
    const chatOutputSample =
      event.reportChatOutputSample && fresh?.output_tokens !== undefined
        ? reported?.output_tokens
        : undefined;
    return chatOutputSample === undefined ? frame : { ...frame, chatOutputSample };
  }

  markChatCompleted(index: number): void {
    if (index < 30) {
      const bit = 1 << index;
      if ((this.chatCompletedMask & bit) === 0) {
        this.chatCompletedMask |= bit;
        this.chatCompletedCount++;
      }
      return;
    }
    const set = (this.chatCompleted ??= new Set());
    if (!set.has(index)) {
      set.add(index);
      this.chatCompletedCount++;
    }
  }

  private observeReportedOutput(output: string | undefined): void {
    if (output === undefined) return;
    const prior = this.lastReportedOutput;
    if (
      prior !== undefined &&
      (output.length < prior.length || (output.length === prior.length && output < prior))
    ) {
      this.usageFailed = true;
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Provider cumulative output usage regressed",
      );
    }
    this.lastReportedOutput = output;
  }

  private confirmFinalOutput(
    output: string,
    chunks: number,
    finality: "explicit" | "inline",
  ): void {
    if (output === "0" && chunks > 0) {
      this.usageFailed = true;
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Final zero usage conflicts with streamed output",
      );
    }
    this.outputUsageFinality = finality;
  }

  private observeUsage(
    reported: Usage | undefined,
    payload: Record<string, unknown>,
    fresh: Usage | undefined,
    finalUsageFrame: boolean,
    chunks: number,
    inlineChatFrame: boolean,
  ): boolean {
    const gemini = this.kind === "gemini" ? optionalObject(payload.usageMetadata) : undefined;
    const candidateCount = gemini
      ? readUsageQuantity(gemini, "candidatesTokenCount", "output_tokens")
      : undefined;
    if (gemini && finalUsageFrame) {
      this.pendingGeminiTotal =
        candidateCount === undefined
          ? (readUsageQuantity(gemini, "totalTokenCount", "output_tokens") ??
            this.pendingGeminiTotal)
          : undefined;
    }
    if (!reported) return false;
    let hasFreshOutput = fresh?.output_tokens !== undefined;
    if (gemini) {
      const input =
        reported.input_tokens === undefined
          ? undefined
          : BigInt(reported.input_tokens) + BigInt(reported.cached_input_tokens ?? "0");
      const total = this.pendingGeminiTotal;
      const reasoning = reported.reasoning_tokens ?? "0";
      const inferredZero =
        total !== undefined && input !== undefined && BigInt(total) === input + BigInt(reasoning);
      const candidates = candidateCount ?? (inferredZero ? "0" : undefined);
      if (inferredZero) reported.output_tokens = reasoning;
      this.observeReportedOutput(candidates);
      hasFreshOutput = (finalUsageFrame || inlineChatFrame) && candidates !== undefined;
      const thoughtUsage = readUsageQuantity(gemini, "thoughtsTokenCount", "reasoning_tokens");
      if (thoughtUsage !== undefined) {
        this.geminiThoughtUsagePending = false;
        if (candidates === undefined && this.pendingFinalCandidates !== undefined) {
          reported.output_tokens = (
            BigInt(this.pendingFinalCandidates) + BigInt(thoughtUsage)
          ).toString();
          hasFreshOutput = true;
        }
        this.pendingFinalCandidates = undefined;
      }
      if (this.geminiThoughtUsagePending) {
        if ((finalUsageFrame || inlineChatFrame) && candidates !== undefined)
          this.pendingFinalCandidates = candidates;
        delete reported.output_tokens;
      }
      if (finalUsageFrame)
        this.geminiTotalConflict =
          candidates === undefined &&
          total !== undefined &&
          input !== undefined &&
          reported.output_tokens !== undefined &&
          BigInt(total) !== input + BigInt(reported.output_tokens);
    } else {
      this.observeReportedOutput(reported.output_tokens);
    }
    if (
      reported.input_tokens === "0" &&
      !hasPositivePromptCache(reported) &&
      fresh?.input_tokens !== "0"
    )
      delete reported.input_tokens;
    const freshOutput = hasFreshOutput ? reported.output_tokens : undefined;
    if (freshOutput !== undefined) {
      if (finalUsageFrame) this.confirmFinalOutput(freshOutput, chunks, "explicit");
      else if (inlineChatFrame) this.inlineChatOutputUsage = freshOutput;
    }
    this.usage = reported;
    return finalUsageFrame && freshOutput !== undefined;
  }
}
