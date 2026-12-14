import { ModelError, optionalObject } from "../values/errors.ts";
import type { Protocol, Usage, UsageCachePartition, UsageDialect } from "../values/vocabulary.ts";
import type { StreamNonTextOutput } from "./stream-decode.ts";
import {
  assertCompleteCacheWriteUsage,
  clearCacheWriteUsage,
  completeFinalTokenUsage,
  extractStreamUsage,
  extractUsage,
  mergeStreamCacheWrites,
  openAIStreamUsageTotal,
  readUsageQuantity,
  usageTotalConflict,
  usageTotalConflicts,
} from "./usage.ts";
import {
  hasPositivePromptCache,
  retainInputEvidence,
  withoutPromptPartition,
} from "./usage-input.ts";
import { geminiOutputTokens } from "./token-usage-evidence.ts";

import { createHostedToolHistory } from "./usage-tool-outputs.ts";
import { createOpenAIStreamTotals } from "./stream-openai-totals.ts";

const FINAL_USAGE_FRAME = { finalUsageFrame: true } as const;
const FINAL_OUTPUT_FRAME = { finalUsageFrame: true, finalOutputUsageFrame: true } as const;
const INLINE_CHAT_USAGE_FRAME = { inlineChatUsageFrame: true } as const;

function promptTokenTotal(usage: Usage | undefined): bigint | undefined {
  if (usage?.input_tokens === undefined) return undefined;
  return BigInt(usage.input_tokens) + BigInt(usage.cached_input_tokens ?? "0");
}

type GeminiTerminalCounts = Partial<
  Record<"prompt" | "tool" | "cache" | "candidates" | "thoughts", bigint>
>;

function advanceGeminiTerminalCounts(
  previous: GeminiTerminalCounts,
  metadata: Record<string, unknown>,
  candidates: string | undefined,
  fixedTotal: boolean,
  declaredTotal: string | undefined,
): GeminiTerminalCounts | undefined {
  const next = { ...previous };
  const fields = {
    prompt: readUsageQuantity(metadata, "promptTokenCount", "input_tokens"),
    tool: readUsageQuantity(metadata, "toolUsePromptTokenCount", "input_tokens"),
    cache: readUsageQuantity(metadata, "cachedContentTokenCount", "cached_input_tokens"),
    candidates,
    thoughts: readUsageQuantity(metadata, "thoughtsTokenCount", "reasoning_tokens"),
  };
  for (const key of Object.keys(fields) as (keyof GeminiTerminalCounts)[]) {
    const raw = fields[key];
    if (raw === undefined) continue;
    const value = BigInt(raw);
    const prior = previous[key];
    if (prior !== undefined && (fixedTotal ? value !== prior : value < prior)) return;
    next[key] = value;
  }
  if (
    previous.prompt !== undefined &&
    previous.cache !== undefined &&
    next.prompt !== undefined &&
    next.cache !== undefined &&
    next.prompt - next.cache < previous.prompt - previous.cache
  )
    return;
  if (declaredTotal !== undefined) {
    const { prompt, tool, cache, candidates, thoughts } = next;
    const withoutExtraThoughts = (prompt ?? cache ?? 0n) + (tool ?? 0n) + (candidates ?? 0n);
    const sum = withoutExtraThoughts + (thoughts ?? 0n);
    const total = BigInt(declaredTotal);
    const inclusive =
      candidates !== undefined && candidates >= (thoughts ?? 0n) && withoutExtraThoughts === total;
    if (
      !inclusive &&
      (sum > total ||
        (prompt !== undefined &&
          tool !== undefined &&
          candidates !== undefined &&
          thoughts !== undefined &&
          sum !== total))
    )
      return;
  }
  return next;
}

export class StreamUsage {
  usage: Usage | undefined;
  outputUsageFinality: "explicit" | "inline" | undefined;
  private lastReportedOutput: string | undefined;
  private inlineChatOutputUsage: string | undefined;
  private geminiThoughtUsagePending = false;
  private pendingFinalCandidates: string | undefined;
  private geminiTerminalCounts: GeminiTerminalCounts = {};
  private pendingGeminiTotal: string | undefined;
  private openAITotals: ReturnType<typeof createOpenAIStreamTotals> | undefined;
  private completedTools: ReturnType<typeof createHostedToolHistory> | undefined;
  private usesAliasedCacheWrites = false;
  private geminiTotalConflict = false;
  private chatCompleted = false;
  private chatText = false;
  private chatUsageReported = false;
  private plainChat = true;
  private confirmedInput = false;
  private usageFailed = false;

  get outputTokenFloor(): string | undefined {
    const count = this.lastReportedOutput;
    const reasoning = this.kind === "gemini" ? this.usage?.reasoning_tokens : undefined;
    const input = promptTokenTotal(this.usage);
    return count !== undefined && reasoning !== undefined
      ? geminiOutputTokens(count, reasoning, input?.toString(), this.pendingGeminiTotal)
      : count;
  }

  settlementUsage(usage = this.usage): Usage | undefined {
    if (!this.geminiThoughtUsagePending || usage?.reasoning_tokens === undefined) return usage;
    const { reasoning_tokens: _provisional, ...confirmed } = usage;
    return retainInputEvidence(usage, confirmed);
  }

  get settlementEvidence() {
    return {
      usage: this.settlementUsage(),
      finality: this.outputUsageFinality,
      finalInputUsage: this.confirmedInput,
      canOmitChatUsage:
        this.plainChat &&
        this.chatCompleted &&
        this.chatText &&
        (!this.chatUsageReported || this.usage !== undefined),
      outputTokenFloor: this.outputTokenFloor,
      reportedTotal: this.pendingGeminiTotal ?? this.openAITotals?.total,
    };
  }

  get failed(): boolean {
    return this.usageFailed || this.geminiTotalConflict;
  }

  private chatUsageError: ModelError | undefined;

  get terminalChatUsageError(): ModelError | undefined {
    return this.chatUsageError;
  }

  observeTerminalChatUsage<T>(read: () => T): T | undefined {
    if (this.chatUsageError) return undefined;
    try {
      return read();
    } catch (error) {
      if (
        !this.chatChoiceFinished ||
        !(error instanceof ModelError) ||
        (error.code !== "usage_alias_conflict" && error.code !== "invalid_upstream_usage")
      )
        throw error;
      this.usageFailed = true;
      this.chatUsageError = error;
      return undefined;
    }
  }

  assertFinalUsage(): void {
    if (this.chatUsageError) throw this.chatUsageError;
    if (this.geminiTotalConflict) throw usageTotalConflict(this.kind);
  }

  assertUsageTotal(usage: Usage | undefined): void {
    assertCompleteCacheWriteUsage(usage, this.kind, this.options.cachePartition);
    const total = this.pendingGeminiTotal ?? this.openAITotals?.total;
    if (usageTotalConflicts(usage, total)) {
      this.usageFailed = true;
      throw usageTotalConflict(this.kind);
    }
  }

  completeUsage(usage: Usage | undefined): Usage | undefined {
    const total = this.pendingGeminiTotal ?? this.openAITotals?.total;
    const completed = completeFinalTokenUsage(
      usage,
      total,
      this.kind,
      this.openAITotals?.canDeriveCacheHits ?? false,
    );
    this.openAITotals?.validatePartition(usage, completed);
    return completed;
  }

  constructor(
    private readonly source: Protocol,
    private readonly kind: UsageDialect,
    private readonly options: {
      cachePartition?: UsageCachePartition | undefined;
    },
  ) {}

  get chatChoiceFinished(): boolean {
    return this.source === "chat" && this.chatCompleted;
  }

  finishChat(chunks: number, hasExplicitAliasedOutput: boolean): void {
    if (!this.chatChoiceFinished) {
      this.usageFailed = true;
      throw new ModelError(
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

  resetOutput(
    addsThought: boolean,
    chatWasCompleted: boolean,
    nonText?: StreamNonTextOutput,
  ): void {
    if (chatWasCompleted && (this.openAITotals?.total || this.outputUsageFinality === "explicit")) {
      this.usageFailed = true;
      throw new ModelError(
        502,
        "unexpected_trailing_event",
        "Provider sent output after the final Chat usage",
      );
    }
    this.outputUsageFinality = undefined;
    this.inlineChatOutputUsage = undefined;
    this.pendingFinalCandidates = undefined;
    this.pendingGeminiTotal = undefined;
    this.confirmedInput = false;
    if (this.source !== "chat" || chatWasCompleted) this.openAITotals = undefined;
    this.geminiTotalConflict = false;
    if (this.kind === "gemini" && addsThought) this.geminiThoughtUsagePending = true;
    if (!this.usage) return;
    delete this.usage.output_tokens;
    if (this.kind !== "gemini") delete this.usage.reasoning_tokens;
    clearStreamMediaUsage(this.usage, nonText);
  }

  consume(
    body: Record<string, unknown>,
    event: {
      type?: string;
      terminal: boolean;
      messageStopUsage: boolean;
      ignoreOutputUsage: boolean;
      outputChunks: number;
      reportChatOutputSample: boolean;
      aliasedCacheWrites?: Usage | undefined;
      aliasedUsage?: Usage | undefined;
    },
  ):
    | {
        replaceInputUsage?: true;
        finalUsageFrame?: true;
        finalOutputUsageFrame?: true;
        inlineChatUsageFrame?: true;
        chatOutputSample?: string;
      }
    | undefined {
    const hasAliasedOutput = event.aliasedUsage?.output_tokens !== undefined;
    const hasAliasedInput = event.aliasedUsage?.input_tokens !== undefined;
    const hasAliasedCache = event.aliasedUsage?.cached_input_tokens !== undefined;
    const usePreviousTokensForTotal =
      !hasAliasedInput &&
      !hasAliasedOutput &&
      !hasAliasedCache &&
      this.source === "chat" &&
      this.outputUsageFinality === "explicit";
    const usageBody =
      this.source === "responses" && this.kind === "openai"
        ? (this.completedTools ??= createHostedToolHistory())(
            body,
            event.type ?? "",
            event.terminal,
          )
        : body;
    const choices = Array.isArray(body.choices) ? body.choices : undefined;
    const inlineChatUsageFrame = this.chatChoiceFinished && Boolean(choices?.length);
    const finalUsageFrame =
      event.terminal ||
      event.messageStopUsage ||
      (this.chatChoiceFinished && choices?.length === 0);
    const hasFinalUsage = finalUsageFrame || inlineChatUsageFrame;
    const partitionedChat =
      this.source === "chat" &&
      this.kind === "openai" &&
      this.options.cachePartition?.miss_field &&
      !this.options.cachePartition.writes;
    if (this.source === "chat" && body.usage !== undefined && body.usage !== null)
      this.chatUsageReported = true;
    const pairedFrame = partitionedChat && hasFinalUsage;
    const terminal = pairedFrame
      ? extractUsage(body, this.kind, undefined, this.options.cachePartition)
      : undefined;
    let replaceInputUsage = false;
    if (pairedFrame) {
      this.openAITotals ??= createOpenAIStreamTotals();
      replaceInputUsage = this.openAITotals.preparePartition(
        this.usage,
        terminal,
        openAIStreamUsageTotal(body, this.source),
        event.aliasedUsage,
      );
      if (replaceInputUsage) {
        this.confirmedInput = false;
        if (this.usage) this.usage = withoutPromptPartition(this.usage);
      }
    }
    const { payload, usage, envelope } = extractStreamUsage(
      usageBody,
      this.source,
      this.kind,
      this.usage,
      this.options.cachePartition,
      usePreviousTokensForTotal,
    );
    let reported = usage;
    this.usesAliasedCacheWrites ||= event.aliasedCacheWrites !== undefined;
    if (this.usesAliasedCacheWrites) {
      const cacheWrites = mergeStreamCacheWrites(
        payload,
        this.kind,
        event.aliasedCacheWrites,
        this.usage,
        this.options.cachePartition,
        envelope,
      );
      if (cacheWrites) {
        reported ??= this.usage ? retainInputEvidence(this.usage, { ...this.usage }) : {};
        clearCacheWriteUsage(reported);
        Object.assign(reported, cacheWrites);
      }
    }
    if (event.ignoreOutputUsage && reported) {
      delete reported.output_tokens;
      delete reported.reasoning_tokens;
    }
    const fresh = pairedFrame
      ? terminal
      : partitionedChat || hasFinalUsage || event.reportChatOutputSample
        ? extractUsage(payload, this.kind, undefined, this.options.cachePartition, true, envelope)
        : undefined;
    if (partitionedChat && !hasFinalUsage && (fresh || event.aliasedUsage)) {
      this.openAITotals ??= createOpenAIStreamTotals();
      this.openAITotals.observePartitionSample(
        fresh,
        openAIStreamUsageTotal(body, this.source),
        event.aliasedUsage,
      );
    }
    if (
      hasFinalUsage &&
      (fresh?.input_tokens !== undefined || event.aliasedUsage?.input_tokens !== undefined)
    )
      this.confirmedInput = true;
    if (hasFinalUsage && this.kind === "openai") {
      const total = openAIStreamUsageTotal(body, this.source);
      const priorCounts = reported ?? this.usage;
      const input =
        fresh?.input_tokens !== undefined
          ? priorCounts?.input_tokens
          : (event.aliasedUsage?.input_tokens ?? priorCounts?.input_tokens);
      const output =
        fresh?.output_tokens ??
        event.aliasedUsage?.output_tokens ??
        (this.outputUsageFinality === "explicit" || this.source !== "chat"
          ? priorCounts?.output_tokens
          : undefined);
      const cached =
        fresh?.cached_input_tokens ??
        event.aliasedUsage?.cached_input_tokens ??
        priorCounts?.cached_input_tokens;
      const counts: Usage = {
        ...priorCounts,
        ...(input === undefined ? {} : { input_tokens: input }),
        ...(output === undefined ? {} : { output_tokens: output }),
        ...(cached === undefined ? {} : { cached_input_tokens: cached }),
      };
      if (priorCounts) retainInputEvidence(priorCounts, counts);
      const reasoning = fresh?.reasoning_tokens ?? event.aliasedUsage?.reasoning_tokens;
      if (reasoning !== undefined) counts.reasoning_tokens = reasoning;
      this.openAITotals ??= createOpenAIStreamTotals();
      try {
        this.openAITotals.observe(
          counts,
          total,
          output !== undefined,
          inlineChatUsageFrame,
          fresh,
          event.aliasedUsage,
        );
      } catch (error) {
        this.usageFailed = true;
        throw error;
      }
      if (
        hasAliasedInput &&
        fresh?.input_tokens === undefined &&
        priorCounts?.input_tokens !== undefined
      ) {
        reported ??= { ...priorCounts };
        delete reported.input_tokens;
      }
    }
    const confirmsOutput = this.observeUsage(
      reported,
      payload,
      hasFinalUsage ? fresh : undefined,
      finalUsageFrame,
      event.outputChunks,
      inlineChatUsageFrame,
      hasAliasedOutput,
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
    if (!replaceInputUsage && chatOutputSample === undefined) return frame;
    return {
      ...frame,
      ...(replaceInputUsage && { replaceInputUsage: true }),
      ...(chatOutputSample !== undefined && { chatOutputSample }),
    };
  }

  observeChatDelta(plain: boolean, hasText: boolean) {
    this.plainChat &&= plain;
    this.chatText ||= hasText;
  }

  markChatCompleted(reason: string): void {
    this.plainChat &&= reason === "stop" || reason === "length";
    this.chatCompleted = true;
  }

  private observeReportedOutput(output: string | undefined): void {
    if (output === undefined) return;
    const prior = this.lastReportedOutput;
    if (
      prior !== undefined &&
      (output.length < prior.length || (output.length === prior.length && output < prior))
    ) {
      this.usageFailed = true;
      throw new ModelError(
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
      throw new ModelError(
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
    hasAliasedOutput: boolean,
  ): boolean {
    const gemini = this.kind === "gemini" ? optionalObject(payload.usageMetadata) : undefined;
    const candidateCount = gemini
      ? readUsageQuantity(gemini, "candidatesTokenCount", "output_tokens")
      : undefined;
    if (gemini && finalUsageFrame) {
      const total = readUsageQuantity(gemini, "totalTokenCount", "output_tokens");
      const prior = this.pendingGeminiTotal;
      const previous = this.usage;
      const previousInput = promptTokenTotal(previous);
      const nextInput = promptTokenTotal(reported);
      const previousVerified =
        prior !== undefined &&
        previousInput !== undefined &&
        previous?.output_tokens !== undefined &&
        !usageTotalConflicts(previous, prior);
      const fixedTotal = prior !== undefined && (total === undefined || total === prior);
      const counts = advanceGeminiTerminalCounts(
        this.geminiTerminalCounts,
        gemini,
        candidateCount,
        fixedTotal,
        total ?? prior,
      );
      if (!counts || (previousVerified && nextInput !== undefined && nextInput < previousInput)) {
        this.usageFailed = true;
        throw usageTotalConflict(this.kind);
      }
      this.geminiTerminalCounts = counts;
      if (reported && counts.candidates !== undefined)
        reported.output_tokens = geminiOutputTokens(
          counts.candidates.toString(),
          reported.reasoning_tokens,
          nextInput?.toString(),
          total ?? prior,
        );
      if (total !== undefined) {
        if (prior !== undefined && prior !== total) {
          const verifiedAdvance =
            previousVerified &&
            nextInput !== undefined &&
            reported?.output_tokens !== undefined &&
            BigInt(total) > BigInt(prior) &&
            !usageTotalConflicts(reported, total);
          if (!verifiedAdvance) {
            this.usageFailed = true;
            throw usageTotalConflict(this.kind);
          }
        }
        this.pendingGeminiTotal = total;
      }
    }
    if (!reported) return false;
    let hasFreshOutput = fresh?.output_tokens !== undefined;
    if (gemini) {
      const input = promptTokenTotal(reported);
      const total = this.pendingGeminiTotal;
      const reasoning = reported.reasoning_tokens ?? "0";
      const inferredZero =
        candidateCount === undefined &&
        total !== undefined &&
        input !== undefined &&
        BigInt(total) === input + BigInt(reasoning);
      const candidates = candidateCount ?? (inferredZero ? "0" : undefined);
      if (candidates !== undefined)
        reported.output_tokens = geminiOutputTokens(
          candidates,
          reasoning,
          input?.toString(),
          total,
        );
      this.observeReportedOutput(candidates);
      hasFreshOutput = (finalUsageFrame || inlineChatFrame) && candidates !== undefined;
      const thoughtUsage = readUsageQuantity(gemini, "thoughtsTokenCount", "reasoning_tokens");
      if (thoughtUsage !== undefined) {
        this.geminiThoughtUsagePending = false;
        if (candidates === undefined && this.pendingFinalCandidates !== undefined) {
          reported.output_tokens = geminiOutputTokens(
            this.pendingFinalCandidates,
            thoughtUsage,
            input?.toString(),
            total,
          );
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
          (!hasAliasedOutput || candidates !== undefined) && usageTotalConflicts(reported, total);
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

export function clearStreamMediaUsage(
  usage: Usage,
  nonText: StreamNonTextOutput | undefined,
): void {
  if (nonText?.image) {
    delete usage.image_output_tokens;
    delete usage.images;
  }
  if (nonText?.audio) {
    delete usage.audio_output_tokens;
    delete usage.audio_seconds;
    delete usage.audio_ms;
  }
}
