import { GatewayError, providerObject as object, optionalObject, text } from "@gateway/contracts";
import { encodeSSE, hasChatToolDelta, type SSEEvent } from "./sse.ts";
import { signedGeminiCallId } from "./gemini-call-id.ts";
import { citationBytes, readChatCitations, type UrlCitation } from "./response-citations.ts";
import { ResponsesStreamContent } from "./stream-responses-content.ts";
import { StreamUsage } from "./stream-usage.ts";
import { OrderedStreamOutput } from "./stream-ordered-output.ts";
import {
  readResponsesToolFrame,
  responsesStreamError,
  ResponsesToolArguments,
  type ResponsesToolFrame,
} from "./stream-responses.ts";
import { parseProviderJson, stringifyExact } from "./json.ts";
import {
  consumeMessagesStreamEvent,
  createNativeChatUsageTail,
  encodeSameProtocolEvent,
} from "./stream-passthrough.ts";
import type { Protocol, Usage, UsageCachePartition, UsageDialect } from "@gateway/kernel";
import type { ThinkingDisplay } from "./request.ts";
import {
  finishReason,
  blockedPrompt,
  hasConversationCompletion,
  isConversationTrailer,
  responsesIncompleteFinish,
} from "./finish.ts";
import {
  isGeminiThoughtMetadata,
  newCallId,
  readChatContent,
  readChatReasoning,
  readUpstreamRefusal,
  type Completion,
} from "./response.ts";
import {
  encodeChatStreamChunk,
  encodeChatStreamDelta,
  encodeResponsesStreamDelta,
  encodeStreamComplete,
  encodeStreamStart,
  type StreamDelta,
} from "./stream-encode.ts";
import {
  observeChatContent,
  observePlaintext,
  observeToolPlaintext,
  type PlaintextStats,
} from "./plaintext.ts";

const streamEncoder = new TextEncoder();

export type { StreamDelta } from "./stream-encode.ts";

export class StreamTranslator {
  private readonly metering: StreamUsage;
  get usage(): Usage | undefined {
    return this.metering.usage;
  }
  get settlementEvidence() {
    return this.metering.settlementEvidence;
  }
  get finalOutputUsage(): boolean {
    return this.metering.outputUsageFinality !== undefined;
  }
  readonly observedOutput: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  terminal = false;
  private streamFailed = false;
  get failed(): boolean {
    return this.streamFailed || this.metering.failed;
  }
  private finish: Completion["finish"] = "stop";
  private started = false;
  private sequence = 0;
  private tools: Map<number, { id: string; name: string; args: string }> | undefined;
  private textBlocks: Map<number, string> | undefined;
  private reasoningBlocks: Map<number, string> | undefined;
  private refusalBlocks: Map<number, string> | undefined;
  private responseCitations: UrlCitation[] | undefined;
  private responsesContent: ResponsesStreamContent | undefined;
  private openBlocks: Set<number> | undefined;
  private accumulatedBytes = 0;
  holdTerminal = false;
  private targetIndices: Map<string, number> | undefined;
  private nextTargetIndex = 0;
  private deferredResponseToolCount = 0;
  private lastInputBlock: string | undefined;
  private orderedOutput: OrderedStreamOutput | undefined;
  private responsesToolArguments: ResponsesToolArguments | undefined;
  private geminiCompleted = false;
  private readonly nativeChatUsageTail: ReturnType<typeof createNativeChatUsageTail> | undefined;
  private geminiCalls: Map<string, { args: string; name: string; signature?: string }> | undefined;
  private streamIdentity: Parameters<typeof encodeChatStreamChunk>[0] | undefined;
  private get identity() {
    return (this.streamIdentity ??= {
      id: `gen_${crypto.randomUUID()}`,
      model: this.model,
      created: Math.floor(Date.now() / 1000),
      includeChatUsage: this.options.includeChatUsage === true,
    });
  }
  private readonly maxAggregate: number;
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
      thinkingDisplay?: ThinkingDisplay | undefined;
      includeChatUsage?: boolean;
    } = {},
  ) {
    this.maxAggregate = options.maxAggregate ?? 1_048_576;
    this.metering = new StreamUsage(source, kind, options);
    if (source === "chat" && target === source && options.includeChatUsage)
      this.nativeChatUsageTail = createNativeChatUsageTail(model, kind === "openai");
  }

  private failProviderStream(): never {
    this.streamFailed = true;
    throw new GatewayError(502, "provider_stream_error", "Provider reported a stream error");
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
    outputUsageBoundary?: "replace" | "ignore";
    finalUsageFrame?: true;
    finalOutputUsageFrame?: true;
    inlineChatUsageFrame?: true;
    chatOutputSample?: string;
  } {
    if (this.source === "responses" && event.event === "response.failed") this.failProviderStream();
    if (this.terminal) {
      if (!event.data) return { chunks: [], terminal: true };
      const late = parsedBody ?? object(parseProviderJson(event.data));
      if (this.source !== "gemini" || !isConversationTrailer(this.source, late, this.kind)) {
        this.streamFailed = true;
        throw new GatewayError(
          502,
          "unexpected_trailing_event",
          "Provider sent data after terminal completion",
        );
      }
      const metering = this.metering.consume(late, {
        terminal: true,
        messageStopUsage: false,
        ignoreOutputUsage: false,
        outputChunks: this.observedOutput.chunks,
        reportChatOutputSample,
        aliasedCacheWrites,
        aliasedUsage,
      });
      return {
        chunks: this.source === this.target ? [encodeSSE(late)] : [],
        terminal: true,
        ...metering,
      };
    }
    const chunks: Uint8Array[] = [];
    if (!event.data)
      return {
        chunks: this.source === this.target ? [streamEncoder.encode(event.wire)] : [],
        terminal: false,
      };
    if (event.data === "[DONE]") {
      if (this.source !== "chat")
        throw new GatewayError(502, "invalid_upstream", "Unexpected terminal sentinel");
      this.metering.finishChat(this.observedOutput.chunks, hasExplicitAliasedOutput);
      this.terminal = true;
      return {
        chunks:
          this.source === this.target && !this.nativeChatUsageTail ? [encodeSSE("[DONE]")] : [],
        terminal: true,
      };
    }
    const body = parsedBody ?? object(parseProviderJson(event.data));
    if (
      (this.source === "chat" || this.source === "messages") &&
      hasConversationCompletion(this.source, body)
    )
      this.holdTerminal = true;
    const rawType = text(body.type, event.event);
    const responsesTerminal =
      this.source === "responses" &&
      (rawType === "response.completed" || rawType === "response.incomplete");
    if (body.error || event.event === "error") this.failProviderStream();
    if (body.type === "error" || body.type === "response.failed") this.failProviderStream();
    if (this.source === "responses") {
      const error = responsesStreamError(
        rawType,
        body,
        responsesTerminal,
        this.target !== this.source && this.target !== "chat",
      );
      if (error) {
        this.streamFailed = true;
        throw error;
      }
    }
    if (this.source === "gemini" && Array.isArray(body.candidates))
      for (const raw of body.candidates) {
        const candidate = optionalObject(raw);
        const index = Number(candidate.index ?? 0);
        if (index !== 0)
          throw new GatewayError(
            502,
            "invalid_upstream",
            "Candidate index exceeds requested count",
          );
        if (candidate.finishReason) this.geminiCompleted = true;
      }
    let terminalNow =
      this.source === "responses"
        ? responsesTerminal
        : this.source === "messages"
          ? rawType === "message_stop"
          : this.source === "gemini" && this.geminiCompleted;
    if (this.source === "gemini" && blockedPrompt(body)) {
      terminalNow = true;
      this.finish = "content_filter";
    }
    const sameProtocol = this.source === this.target;
    const chatWasCompleted = this.metering.chatChoiceFinished;
    let hasSourceText = false;
    let hasChatTool = false;
    let addsOutput = false;
    let addsThought = false;
    const previousOutputChunks = this.observedOutput.chunks;
    let deltas: StreamDelta[] | undefined;
    let truncatedTools: number[] | undefined;
    const pushDelta = (d: StreamDelta) => {
      if (d.type === "reasoning" && this.options.thinkingDisplay === "omitted") return;
      if (d.type !== "tool" && d.text.length === 0) return;
      (deltas ??= []).push(d);
    };
    if (this.source === "chat") {
      const choices = Array.isArray(body.choices) ? body.choices : [];
      if (!sameProtocol && choices.length > 1)
        throw new GatewayError(
          502,
          "conversion_loss",
          "Multiple stream choices cannot be converted",
        );
      for (const raw of choices) {
        const choice = object(raw);
        const index = Number(choice.index ?? 0);
        if (index !== 0)
          throw new GatewayError(502, "invalid_upstream", "Choice index exceeds requested count");
        const rawDelta = choice.delta;
        let reasoningDelta: string | undefined;
        if (rawDelta !== null && typeof rawDelta === "object" && !Array.isArray(rawDelta)) {
          const d = rawDelta as Record<string, unknown>;
          if (d.audio) this.observedOutput.capture?.invalidate();
          if (trackSourceContent && !hasChatTool) hasChatTool = hasChatToolDelta(d);
          reasoningDelta = readChatReasoning(d, this.options.reasoningPath, !sameProtocol);
          if (reasoningDelta) {
            addsThought = true;
            observePlaintext(this.observedOutput, reasoningDelta, "reasoning", index);
          }
          if (observeChatContent(this.observedOutput, d.content, index)) hasSourceText = true;
          if (typeof d.refusal === "string" && d.refusal.length > 0) {
            hasSourceText = true;
            observePlaintext(this.observedOutput, d.refusal, "refusal", index);
          }
          if (
            d.function_call &&
            typeof d.function_call === "object" &&
            !Array.isArray(d.function_call)
          ) {
            const fc = d.function_call as Record<string, unknown>;
            observeToolPlaintext(this.observedOutput, fc, index, 0);
          }
          if (Array.isArray(d.tool_calls)) {
            for (const rawCall of d.tool_calls) {
              const call = optionalObject(rawCall);
              observeToolPlaintext(
                this.observedOutput,
                optionalObject(call.function),
                index,
                Number(call.index ?? 0),
              );
            }
          }
          if (
            hasSourceText ||
            reasoningDelta ||
            d.audio ||
            d.function_call ||
            (Array.isArray(d.tool_calls) && d.tool_calls.length > 0)
          ) {
            addsOutput = true;
          }
        }
        if (choice.finish_reason !== undefined && choice.finish_reason !== null) {
          if (typeof choice.finish_reason !== "string" || !choice.finish_reason)
            throw new GatewayError(502, "invalid_upstream", "Invalid choice completion reason");
          this.metering.markChatCompleted();
          this.observedOutput.capture?.observeChatFinish(index, choice.finish_reason);
        }
        if (!sameProtocol) {
          const delta = optionalObject(choice.delta);
          const refusal = readUpstreamRefusal(delta.refusal ?? "");
          if (delta.audio || delta.function_call || (refusal && this.target !== "responses"))
            throw new GatewayError(502, "conversion_loss", "Unsupported stream delta");
          if (refusal) pushDelta({ type: "refusal", index: 0, text: refusal });
          const citations = readChatCitations(delta.annotations);
          if (citations.length) {
            if (this.target !== "responses")
              throw new GatewayError(
                502,
                "conversion_loss",
                "Target cannot preserve Chat citations",
              );
            for (const citation of citations) {
              this.retainBytes(citationBytes(citation));
              (this.responseCitations ??= []).push(citation);
            }
          }
          if (reasoningDelta) pushDelta({ type: "reasoning", index: 0, text: reasoningDelta });
          for (const value of readChatContent(delta.content))
            pushDelta({ type: "text", index: 0, text: value });
          if (Array.isArray(delta.tool_calls))
            for (const rawCall of delta.tool_calls) {
              const call = object(rawCall);
              const fn = optionalObject(call.function);
              pushDelta({
                type: "tool",
                index: Number(call.index ?? 0) + 1,
                text: text(fn.arguments),
                ...(call.id ? { id: text(call.id) } : {}),
                ...(fn.name ? { name: text(fn.name) } : {}),
              });
            }
          this.finish = finishReason("chat", choice.finish_reason) ?? this.finish;
        }
      }
    } else if (this.source === "responses") {
      const index = Number(body.output_index ?? 0);
      const content = (this.responsesContent ??= new ResponsesStreamContent(
        this.maxAggregate,
        this.target,
        this.observedOutput,
        this.options.thinkingDisplay,
      ));
      const observeContent: Parameters<ResponsesStreamContent["consume"]>[3] = (
        delta,
        part,
        kind,
        render = true,
      ) => {
        if (delta.type === "reasoning") addsThought = true;
        else hasSourceText = true;
        observePlaintext(
          this.observedOutput,
          delta.text,
          kind ?? (delta.type === "refusal" ? "refusal" : "text"),
          delta.index,
          part,
        );
        if (render) pushDelta(delta);
      };
      const observeTool = (
        outputIndex: number,
        frame: ResponsesToolFrame,
        terminalSnapshot = false,
      ) => {
        const argumentsByIndex = (this.responsesToolArguments ??= new ResponsesToolArguments(
          this.maxAggregate,
        ));
        const targetIndex = this.targetIndices?.get(`tool:${outputIndex}`);
        const tool = targetIndex === undefined ? undefined : this.tools?.get(targetIndex);
        const { addition, full, startsTool, alreadyClosed } = argumentsByIndex.observe(
          outputIndex,
          frame,
          !sameProtocol,
        );
        if (this.target === "messages" && frame.kind === "close" && frame.incomplete)
          (truncatedTools ??= []).push(outputIndex);
        if (
          tool &&
          frame.kind === "close" &&
          ((frame.id && frame.id !== tool.id) ||
            (frame.name && frame.name !== tool.name) ||
            (alreadyClosed && frame.arguments !== tool.args) ||
            (terminalSnapshot && !frame.arguments.startsWith(tool.args)))
        )
          throw new GatewayError(502, "conversion_loss", "Responses tool changed after streaming");
        if (startsTool)
          observePlaintext(this.observedOutput, frame.name ?? "", "tool_name", outputIndex);
        observePlaintext(this.observedOutput, addition, "tool_arguments", outputIndex);
        if (startsTool || (tool && addition)) {
          pushDelta({
            type: "tool",
            index: outputIndex,
            text: tool ? addition : full,
            ...(!tool && frame.id !== undefined ? { id: frame.id } : {}),
            ...(!tool && frame.name !== undefined ? { name: frame.name } : {}),
          });
        }
      };
      const observeItem = (outputIndex: number, item: Record<string, unknown>) => {
        if (item.type === "message") content.message(item, outputIndex, observeContent);
        else if (item.type === "reasoning")
          content.reasoningSnapshot(outputIndex, item, observeContent);
        else {
          this.observedOutput.capture?.invalidate();
          if (!sameProtocol)
            throw new GatewayError(502, "conversion_loss", "Unsupported Responses output item");
        }
      };
      content.consume(rawType, body, index, observeContent);
      const toolFrame = readResponsesToolFrame(rawType, body);
      if (toolFrame) observeTool(index, toolFrame);
      else if (
        rawType === "response.output_item.done" &&
        body.item === undefined &&
        this.targetIndices?.has(`tool:${index}`)
      ) {
        this.responsesToolArguments?.close(index);
      } else if (
        rawType === "response.output_item.added" ||
        (rawType === "response.output_item.done" && body.item !== undefined)
      ) {
        observeItem(index, object(body.item));
      }
      if (responsesTerminal) {
        const { output: items } = optionalObject(body.response);
        if (items !== undefined && !Array.isArray(items))
          throw new GatewayError(502, "invalid_upstream", "Invalid Responses output array");
        if (items) {
          content.assertSnapshotIncludes(items);
          this.responsesToolArguments?.assertSnapshotIncludes(items);
        }
        items?.forEach((raw, outputIndex) => {
          const item = object(raw);
          const frame = readResponsesToolFrame("response.output_item.done", { item });
          if (!frame) observeItem(outputIndex, item);
          else {
            if (!frame.name || typeof item.arguments !== "string")
              throw new GatewayError(502, "invalid_upstream", "Invalid Responses function call");
            observeTool(outputIndex, frame, true);
          }
        });
      }
      if (
        responsesTerminal &&
        !sameProtocol &&
        this.responsesToolArguments?.hasToolWithoutIdentity()
      )
        throw new GatewayError(
          502,
          "conversion_loss",
          "Responses tool arguments are missing their tool call",
        );
      if (rawType === "response.incomplete")
        this.finish = responsesIncompleteFinish(body, !sameProtocol);
    } else if (this.source === "messages") {
      const result = consumeMessagesStreamEvent(
        event,
        body,
        sameProtocol,
        this.observedOutput,
        pushDelta,
      );
      hasSourceText ||= result.hasSourceText;
      addsThought ||= result.addsThought;
      if (result.finish) this.finish = result.finish;
    } else {
      const candidates = Array.isArray(body.candidates) ? body.candidates : [];
      if (this.target !== this.source && candidates.length > 1)
        throw new GatewayError(502, "conversion_loss", "Multiple candidates cannot be converted");
      for (const raw of candidates) {
        const candidate = object(raw);
        const content = optionalObject(candidate.content);
        if (Array.isArray(content.parts))
          for (let index = 0; index < content.parts.length; index++) {
            const part = object(content.parts[index]);
            if (typeof part.text !== "string" || part.text.length > 0) addsOutput = true;
            if (part.thought === true && typeof part.text === "string") {
              if (part.text.length > 0) {
                addsThought = true;
                observePlaintext(
                  this.observedOutput,
                  part.text,
                  "reasoning",
                  Number(candidate.index ?? 0),
                );
              }
              pushDelta({ type: "reasoning", index: 0, text: part.text });
              continue;
            }
            if (typeof part.text === "string") {
              if (part.text.length > 0) {
                hasSourceText = true;
                observePlaintext(
                  this.observedOutput,
                  part.text,
                  "text",
                  Number(candidate.index ?? 0),
                );
              }
              pushDelta({ type: "text", index: 0, text: part.text });
            } else if (part.functionCall) {
              const call = object(part.functionCall);
              const args = stringifyExact(call.args ?? {});
              const calls = (this.geminiCalls ??= new Map());
              const nativeId = text(call.id);
              const callName = text(call.name);
              const signature = text(part.thoughtSignature ?? part.thought_signature);
              const candidateIndex = Number(candidate.index ?? 0);
              const identity = nativeId
                ? JSON.stringify([candidateIndex, nativeId])
                : JSON.stringify([candidateIndex, index, callName, args, signature]);
              const prior = calls.get(identity);
              if (prior) {
                if (
                  prior.args !== args ||
                  prior.name !== callName ||
                  (!sameProtocol && signature && prior.signature !== signature)
                )
                  throw new GatewayError(
                    502,
                    "conversion_loss",
                    "Cannot preserve changing Gemini tool snapshots",
                  );
                continue;
              }
              const id = nativeId || newCallId();
              const callIndex = calls.size + 1;
              calls.set(identity, { args, name: callName, ...(signature ? { signature } : {}) });
              observePlaintext(this.observedOutput, callName, "tool_name", callIndex);
              observePlaintext(this.observedOutput, args, "tool_arguments", callIndex);
              pushDelta({
                type: "tool",
                index: callIndex,
                text: args,
                id: sameProtocol ? id : (signedGeminiCallId(nativeId, signature) ?? id),
                name: callName,
              });
            } else if (isGeminiThoughtMetadata(part)) {
              continue;
            } else {
              this.observedOutput.capture?.invalidate();
              if (!sameProtocol)
                throw new GatewayError(502, "conversion_loss", "Unsupported Gemini stream part");
            }
          }
        if (candidate.finishReason) {
          if (this.target !== this.source)
            this.finish = finishReason("gemini", candidate.finishReason) ?? this.finish;
        }
      }
    }
    const ignoreOutputUsage = this.source === "messages" && rawType === "message_start";
    const replaceOutputUsage =
      addsOutput || this.observedOutput.chunks !== previousOutputChunks || responsesTerminal;
    if (replaceOutputUsage) this.metering.resetOutput(addsThought, chatWasCompleted);
    const metering = this.metering.consume(body, {
      terminal: terminalNow,
      messageStopUsage:
        this.source === "messages" && rawType === "message_delta" && this.holdTerminal,
      ignoreOutputUsage,
      outputChunks: this.observedOutput.chunks,
      reportChatOutputSample,
      aliasedCacheWrites,
      aliasedUsage,
    });
    let hasTargetText = false;
    if (sameProtocol) {
      if (this.nativeChatUsageTail?.observe(event, body, metering?.finalOutputUsageFrame === true))
        return { chunks, terminal: terminalNow, ...metering };
      const encoded = encodeSameProtocolEvent(
        this.source,
        this.model,
        this.options.includeChatUsage === true,
        event,
        body,
      );
      if (encoded) chunks.push(encoded);
    } else {
      if (!this.started) chunks.push(...this.start());
      if (deltas)
        for (const delta of deltas) {
          const rendered = this.delta(delta);
          chunks.push(...rendered);
          hasTargetText ||=
            rendered.length > 0 &&
            (delta.type === "text" || delta.type === "refusal") &&
            delta.text.length > 0;
        }
      if (truncatedTools)
        for (const index of truncatedTools)
          this.orderedOutput?.truncateTool(this.targetIndices?.get(`tool:${index}`));
      if (
        this.orderedOutput &&
        ((this.source === "messages" && rawType === "content_block_stop") ||
          (this.source === "responses" && rawType === "response.output_item.done"))
      ) {
        const sourceIndex = Number(body.index ?? body.output_index ?? 0);
        const ready = this.orderedOutput.closeTool(
          this.targetIndices?.get(`tool:${sourceIndex}`),
          this.tools,
          this.source === "responses" && optionalObject(body.item).status === undefined,
        );
        chunks.push(...ready.chunks);
        hasTargetText ||= ready.hasText;
      }
    }
    this.terminal = terminalNow;
    return {
      chunks,
      terminal: terminalNow,
      hasSourceText,
      hasTargetText: sameProtocol ? hasSourceText : hasTargetText,
      ...(trackSourceContent &&
      (hasSourceText ||
        hasChatTool ||
        deltas?.some(
          (delta) => delta.type === "tool" && Boolean(delta.text || delta.id || delta.name),
        ))
        ? { hasSourceContent: true }
        : {}),
      ...(replaceOutputUsage ? { outputUsageBoundary: "replace" } : {}),
      ...(ignoreOutputUsage ? { outputUsageBoundary: "ignore" } : {}),
      ...metering,
    };
  }

  assertComplete(): void {
    this.metering.assertFinalUsage();
    if (!this.terminal || this.failed)
      throw new GatewayError(502, "stream_truncated", "Cannot finalize incomplete stream");
  }

  assertUsageTotal(usage: Usage | undefined): void {
    this.metering.assertUsageTotal(usage);
  }

  finalize(usage: Usage | undefined = this.usage): Uint8Array[] {
    this.assertComplete();
    if (this.source !== this.target) return this.complete(usage);
    return this.nativeChatUsageTail?.complete(usage, this.finalOutputUsage) ?? [];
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
      usage: this.usage,
      nextEvent: (type, body) => this.event(type, body),
    });
  }

  private retainBytes(bytes: number): void {
    if ((this.accumulatedBytes += bytes) > this.maxAggregate)
      throw new GatewayError(502, "conversion_limit", "Converted response aggregate exceeds limit");
  }

  private delta(delta: StreamDelta): Uint8Array[] {
    if (this.target === "chat" && delta.type !== "tool")
      return [encodeChatStreamDelta(this.identity, delta, false, undefined)];
    const ordered =
      this.target === "messages" || this.target === "gemini"
        ? (this.orderedOutput ??= new OrderedStreamOutput(
            this.target,
            this.options.eagerInputTools,
          ))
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
      throw new GatewayError(502, "invalid_upstream", "Stream block index is out of range");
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
        throw new GatewayError(
          502,
          "conversion_limit",
          "Converted response aggregate exceeds limit",
        );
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

  private complete(usage: Usage | undefined): Uint8Array[] {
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
    const annotations = this.target === "chat" ? this.responsesContent?.chatCitations() : undefined;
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
}
