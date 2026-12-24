import { ModelError, optionalObject, providerObject as object, text } from "../values/errors.ts";
import type { Protocol, Usage, UsageCachePartition, UsageDialect } from "../values/vocabulary.ts";
import { encodeSSE, type SSEEvent } from "./sse.ts";
import { hasMediaUsage } from "./usage-modalities.ts";
import { StreamUsage } from "./stream-usage.ts";
import { parseProviderJson } from "./json.ts";
import { createNativeChatUsageTail, encodeSameProtocolEvent } from "./stream-passthrough.ts";
import type { ThinkingDisplay } from "./request.ts";
import type { ResponsesToolBindings } from "./responses-tools.ts";
import { isConversationTrailer, isNamedStreamFailure, streamFinishMarker } from "./finish.ts";
import type { StreamDelta } from "./stream-encode.ts";
import type { PlaintextStats } from "./plaintext.ts";
import { StreamConverter } from "./stream-convert.ts";
import type { StreamDecoder, StreamDecoderContext, StreamNonTextOutput } from "./stream-decode.ts";
import { createChatStreamDecoder } from "./stream-decode-chat.ts";
import { createResponsesStreamDecoder } from "./stream-decode-responses.ts";
import { createMessagesStreamDecoder } from "./stream-decode-messages.ts";
import { createGeminiStreamDecoder } from "./stream-decode-gemini.ts";

const streamDecoders: Record<Protocol, (context: StreamDecoderContext) => StreamDecoder> = {
  chat: createChatStreamDecoder,
  responses: createResponsesStreamDecoder,
  messages: createMessagesStreamDecoder,
  gemini: createGeminiStreamDecoder,
};

const noopPushDelta = () => {};

export type { StreamDelta } from "./stream-encode.ts";

function hasNativePayload(source: Protocol, type: string, body: Record<string, unknown>): boolean {
  if (source === "chat") {
    return (
      Array.isArray(body.choices) &&
      body.choices.some((choice) => {
        const delta = optionalObject(optionalObject(choice).delta);
        return Boolean(text(optionalObject(delta.audio).transcript));
      })
    );
  }
  if (source !== "responses") return false;
  if (type === "response.code_interpreter_call_code.delta") return Boolean(text(body.delta));
  if (type === "response.code_interpreter_call_code.done") return Boolean(text(body.code));
  if (type !== "response.output_item.done") return false;
  const item = optionalObject(body.item);
  return item.type === "code_interpreter_call" && Boolean(text(item.code));
}

export class StreamTranslator {
  private readonly metering: StreamUsage;
  private readonly decoder: StreamDecoder;
  private hasNamedTool = false;
  private readonly converter: StreamConverter | undefined;
  get usage(): Usage | undefined {
    return this.metering.usage;
  }
  get settlementEvidence() {
    return this.metering.settlementEvidence;
  }
  get finalOutputUsage(): boolean {
    return this.metering.outputUsageFinality !== undefined;
  }
  get targetOutput(): PlaintextStats {
    return this.converter?.renderedOutput ?? this.observedOutput;
  }
  readonly observedOutput: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  private readonly nonTextOutput: StreamNonTextOutput = {};
  private finishMarker: string | undefined;
  terminal = false;
  private streamFailed = false;
  get failed(): boolean {
    return this.streamFailed || this.metering.failed;
  }

  get protocolComplete(): boolean {
    return this.terminal && !this.streamFailed;
  }
  holdTerminal = false;
  private passthroughCreated: number | undefined;
  private passthroughSequence = 0;
  private readonly nativeChatUsageTail: ReturnType<typeof createNativeChatUsageTail> | undefined;
  constructor(
    readonly source: Protocol,
    readonly target: Protocol,
    private readonly kind: UsageDialect,
    readonly model: string,
    private readonly options: {
      maxAggregate?: number;
      cachePartition?: UsageCachePartition | undefined;
      reasoningPath?: readonly string[] | undefined;
      eagerInputTools?: ReadonlySet<string> | undefined;
      responsesToolBindings?: ResponsesToolBindings | undefined;
      thinkingDisplay?: ThinkingDisplay | undefined;
      includeChatUsage?: boolean;
      estimatedInputTokens?: number | undefined;
    } = {},
  ) {
    const maxAggregate = options.maxAggregate ?? 1_048_576;
    const convert = source !== target;
    this.metering = new StreamUsage(source, kind, options);
    this.converter = convert
      ? new StreamConverter(
          source,
          target,
          model,
          this.metering,
          maxAggregate,
          options.eagerInputTools,
          options.includeChatUsage === true,
          options.responsesToolBindings,
          options.estimatedInputTokens,
        )
      : undefined;
    this.decoder = streamDecoders[source]({
      target,
      convert,
      observed: this.observedOutput,
      metering: this.metering,
      converter: this.converter,
      maxAggregate,
      reasoningPath: options.reasoningPath,
      thinkingDisplay: options.thinkingDisplay,
    });
    if (source === "chat" && !convert && options.includeChatUsage)
      this.nativeChatUsageTail = createNativeChatUsageTail(
        model,
        kind === "openai",
        options.cachePartition,
        () => (this.passthroughCreated ??= Math.floor(Date.now() / 1000)),
      );
  }

  get terminalChatUsageError(): ModelError | undefined {
    return this.metering.terminalChatUsageError;
  }

  observeTerminalChatUsage<T>(read: () => T): T | undefined {
    return this.metering.observeTerminalChatUsage(read);
  }

  private meter(...args: Parameters<StreamUsage["consume"]>) {
    return this.metering.observeTerminalChatUsage(() => this.metering.consume(...args));
  }

  private failProviderStream(): never {
    this.streamFailed = true;
    throw new ModelError(502, "provider_stream_error", "Provider reported a stream error");
  }

  private failTrailingFrame(): never {
    this.streamFailed = true;
    throw new ModelError(
      502,
      "unexpected_trailing_event",
      "Provider sent data after completed output",
    );
  }

  hasUnmeteredNonTextOutput(usage: Usage | undefined): boolean {
    return Boolean(
      this.nonTextOutput.other ||
      (this.nonTextOutput.image && !hasMediaUsage("image", usage)) ||
      (this.nonTextOutput.audio && !hasMediaUsage("audio", usage)),
    );
  }

  consume(
    event: SSEEvent,
    trackSourceContent = false,
    parsedBody?: Record<string, unknown>,
    hasExplicitAliasedOutput = false,
    reportChatOutputSample = false,
    aliasedCacheWrites?: Usage,
    aliasedUsage?: Usage,
  ): {
    chunks: Uint8Array[];
    terminal: boolean;
    hasSourceText?: boolean;
    hasSourceContent?: boolean;
    hasTargetText?: boolean;
    hasTargetContent?: boolean;
    hasNewOutput?: true;
    nonTextOutput?: StreamNonTextOutput;
    replaceInputUsage?: true;
    outputUsageBoundary?: "replace" | "ignore";
    finalUsageFrame?: true;
    finalOutputUsageFrame?: true;
    inlineChatUsageFrame?: true;
    chatOutputSample?: string;
  } {
    if (isNamedStreamFailure(event.event)) this.failProviderStream();
    if (!event.data) return { chunks: [], terminal: this.terminal };
    if (event.data === "[DONE]") {
      if (this.source !== "chat")
        throw new ModelError(502, "invalid_upstream", "Unexpected terminal sentinel");
      if (this.terminal) this.failTrailingFrame();
      this.metering.observeTerminalChatUsage(() =>
        this.metering.finishChat(this.observedOutput.chunks, hasExplicitAliasedOutput),
      );
      this.terminal = true;
      return {
        chunks:
          this.converter || this.nativeChatUsageTail || this.terminalChatUsageError
            ? []
            : [encodeSSE("[DONE]")],
        terminal: true,
      };
    }
    if (this.terminal && this.source !== "gemini") this.failTrailingFrame();
    const body = parsedBody ?? object(parseProviderJson(event.data));
    const rawType = text(body.type, event.event);
    const finishMarker = streamFinishMarker(this.source, body, rawType);
    if (this.terminal) {
      if (
        isNamedStreamFailure(rawType) ||
        !isConversationTrailer(this.source, body, this.kind) ||
        (finishMarker !== undefined && finishMarker !== this.finishMarker)
      )
        this.failTrailingFrame();
      const metering = this.meter(body, {
        terminal: true,
        messageStopUsage: false,
        ignoreOutputUsage: false,
        outputChunks: this.observedOutput.chunks,
        reportChatOutputSample,
        aliasedCacheWrites,
        aliasedUsage,
      });
      const encodedTrailer = this.converter
        ? undefined
        : encodeSameProtocolEvent(this.source, this.model, false, event, body);
      return {
        chunks: encodedTrailer ? [encodedTrailer] : [],
        terminal: true,
        ...metering,
      };
    }
    if (body.error || isNamedStreamFailure(rawType)) this.failProviderStream();
    if (finishMarker !== undefined) {
      if (this.finishMarker !== undefined && this.finishMarker !== finishMarker) {
        this.observedOutput.capture?.invalidate();
        this.failTrailingFrame();
      }
      this.finishMarker = finishMarker;
    }
    const chunks: Uint8Array[] = [];
    const completedBefore = this.holdTerminal;
    const finishes =
      (this.source === "chat" && finishMarker !== undefined) ||
      (this.source === "messages" && (finishMarker !== undefined || rawType === "message_stop"));
    this.holdTerminal ||= finishes;
    const providerError = this.decoder.providerError(rawType, body);
    if (providerError) {
      this.streamFailed = true;
      throw providerError;
    }
    if (
      completedBefore &&
      !finishes &&
      !isConversationTrailer(this.source, body, this.kind, rawType, true)
    )
      this.failTrailingFrame();
    const chatWasCompleted = this.metering.chatChoiceFinished;
    const previousOutputChunks = this.observedOutput.chunks;
    const omitReasoning = this.options.thinkingDisplay === "omitted";
    let deltas: StreamDelta[] | undefined;
    const collectDeltas = Boolean(this.converter || trackSourceContent);
    const decoded = this.decoder.decode(
      event,
      body,
      rawType,
      trackSourceContent,
      collectDeltas
        ? (delta) => {
            if (delta.type === "reasoning" && omitReasoning) return;
            if (delta.type !== "tool" && delta.text.length === 0) return;
            (deltas ??= []).push(delta);
          }
        : noopPushDelta,
    );
    this.hasNamedTool ||= decoded.hasNamedTool === true;
    const nonTextOutput = decoded.nonTextOutput;
    const hasNewOutput =
      nonTextOutput !== undefined || this.observedOutput.chunks !== previousOutputChunks;
    if (completedBefore && hasNewOutput) this.failTrailingFrame();
    if (nonTextOutput) Object.assign(this.nonTextOutput, nonTextOutput);
    if (this.converter && decoded.finish !== undefined) this.converter.finish = decoded.finish;
    const replaceOutputUsage = hasNewOutput || (this.source === "responses" && decoded.terminal);
    if (replaceOutputUsage)
      this.metering.resetOutput(decoded.addsThought, chatWasCompleted, nonTextOutput);
    const metering = this.meter(body, {
      type: rawType,
      terminal: decoded.terminal,
      messageStopUsage: decoded.usageDelta === true && this.holdTerminal,
      ignoreOutputUsage: decoded.ignoreOutputUsage === true,
      outputChunks: this.observedOutput.chunks,
      reportChatOutputSample,
      aliasedCacheWrites,
      aliasedUsage,
    });
    if (
      this.observedOutput.capture &&
      (BigInt(this.usage?.reasoning_tokens ?? "0") > 0n ||
        BigInt(aliasedUsage?.reasoning_tokens ?? "0") > 0n)
    )
      this.observedOutput.capture.disallowPlainChat();
    if (this.terminalChatUsageError) return { chunks: [], terminal: decoded.terminal };
    const previousTargetChunks = this.targetOutput.chunks;
    let hasTargetText = decoded.hasSourceText;
    if (this.converter) {
      hasTargetText = this.converter.render(
        chunks,
        deltas,
        decoded.truncatedTools,
        decoded.closedBlock,
      );
    } else {
      if (this.source === "chat") {
        if (
          this.passthroughCreated === undefined &&
          typeof body.created === "number" &&
          Number.isFinite(body.created)
        ) {
          this.passthroughCreated = body.created;
        }
        this.passthroughCreated ??= Math.floor(Date.now() / 1000);
      }
      if (this.nativeChatUsageTail?.observe(event, body, metering?.finalOutputUsageFrame === true))
        return { chunks, terminal: decoded.terminal, ...metering };
      const encoded = encodeSameProtocolEvent(
        this.source,
        this.model,
        this.options.includeChatUsage === true,
        event,
        body,
        this.kind === "openai" && (metering?.inlineChatUsageFrame || decoded.terminal)
          ? this.metering.usage
          : undefined,
        {
          chatCreated: this.passthroughCreated,
          assignSequenceNumber:
            this.source === "responses"
              ? (current) => {
                  if (
                    typeof current === "number" &&
                    Number.isSafeInteger(current) &&
                    current >= this.passthroughSequence
                  ) {
                    this.passthroughSequence = current + 1;
                    return undefined;
                  }
                  return this.passthroughSequence++;
                }
              : undefined,
        },
      );
      if (encoded) chunks.push(encoded);
    }
    this.terminal = decoded.terminal;
    const nativePayload = !this.converter && hasNativePayload(this.source, rawType, body);
    return {
      chunks,
      terminal: decoded.terminal,
      hasSourceText: decoded.hasSourceText,
      hasTargetText,
      hasTargetContent: this.converter
        ? this.targetOutput.chunks !== previousTargetChunks
        : decoded.hasSourceText ||
          nativePayload ||
          nonTextOutput !== undefined ||
          (hasNewOutput && (decoded.addsThought || this.hasNamedTool)),
      ...(hasNewOutput ? { hasNewOutput: true } : {}),
      ...(nonTextOutput && { nonTextOutput }),
      ...(nativePayload ||
      (trackSourceContent &&
        (decoded.hasSourceText ||
          decoded.hasChatTool ||
          deltas?.some(
            (delta) => delta.type === "tool" && Boolean(delta.text || delta.id || delta.name),
          )))
        ? { hasSourceContent: true }
        : {}),
      ...(replaceOutputUsage ? { outputUsageBoundary: "replace" } : {}),
      ...(decoded.ignoreOutputUsage ? { outputUsageBoundary: "ignore" } : {}),
      ...metering,
    };
  }

  assertComplete(): void {
    this.metering.assertFinalUsage();
    if (!this.terminal || this.failed)
      throw new ModelError(502, "stream_truncated", "Cannot finalize incomplete stream");
  }

  assertUsageTotal(usage: Usage | undefined): void {
    this.metering.assertUsageTotal(usage);
  }

  completeFinalUsage(usage: Usage | undefined): Usage | undefined {
    return this.protocolComplete ? this.metering.completeUsage(usage) : usage;
  }

  finalize(usage: Usage | undefined = this.usage): Uint8Array[] {
    this.assertComplete();
    if (this.converter) return this.converter.complete(usage, () => this.decoder.chatCitations());
    return this.nativeChatUsageTail?.complete(usage, this.finalOutputUsage) ?? [];
  }
}
