import { GatewayError } from "@gateway/contracts";
import type { Protocol } from "@gateway/ai/values";
import type { PluginAuditEntry } from "@gateway/ledger";
import {
  requireWasmHooks,
  createTerminalBuffer,
  evaluateErrorRules,
  hasAdaptedStreamContent,
  hasSseSubstantiveContent,
  hasWasmProviderHook,
  isNamedStreamFailure,
  parseProviderJson,
  type ProviderStreamFrame,
  type SSEEvent,
  UpstreamStreamError,
  wasmProviderError,
} from "@gateway/ai";
import { createStreamChunkReader, type StreamWriter } from "../stream-relay.ts";
import { describeStreamFailure, openProviderStream } from "./provider-stream.ts";
import { openStreamReview, settleBlockedStream } from "./stream-review.ts";
import {
  deliveredPlaintext,
  snapshotPlaintext,
  resolveConversationUsage,
  settleInterruptedStream,
} from "./stream-settlement.ts";
import type { WasmPrelude } from "./stream-prelude.ts";
import type { RelayedStreamAttempt } from "./stream-attempt.ts";

const EMPTY_BYTES = new Uint8Array(0);

export async function relayConversationStream(
  stream: RelayedStreamAttempt,
  controller: StreamWriter,
  chunkReader: ReturnType<typeof createStreamChunkReader> | null,
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  clientProtocol: Protocol,
  wasmPrelude: WasmPrelude[] | undefined,
) {
  const {
    context: {
      request: { operation, billingAccount },
      telemetry,
      candidate: cand,
      prepared,
      preRequestAudit,
      upstreamStatus,
      describeFailure,
      observeResponse,
    },
    signal: streamSignal,
  } = stream;
  const provider = prepared.resolvedProvider;
  const wasmStream = hasWasmProviderHook(provider, "adapt_stream_event");
  const providerStream = openProviderStream(stream.context, clientProtocol, wasmStream);
  const decoder = prepared.streamFraming.createDecoder();
  let translating: SSEEvent | undefined;
  let wasmState = "";
  let preludeIndex = 0;
  const moderation = openStreamReview(stream, clientProtocol);
  const holdResponsesTerminal = moderation?.holdTerminal;
  const heldTerminalChunks = createTerminalBuffer();
  const streamPluginAudit: PluginAuditEntry[] = [];
  let observedOutputChars = 0;
  let invalidTrailingFrame = false;
  let blockedEarly = false;
  let batchOut: Uint8Array[] | undefined;
  let batchBytes = 0;
  let delivered = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  let batchContent: ReturnType<typeof snapshotPlaintext> | undefined;
  let approvedOutput = false;
  let batchHasText: boolean | undefined = false;

  async function flushBatchOut() {
    if (!batchOut || batchOut.length === 0) return;
    const out = batchOut.length === 1 ? batchOut[0]! : Buffer.concat(batchOut, batchBytes);
    const hasText = batchHasText;
    batchOut = undefined;
    batchBytes = 0;
    batchHasText = false;
    const progress = batchContent;
    const pending = controller.enqueue(
      out,
      hasText,
      progress &&
        (() => {
          delivered = progress;
        }),
    );
    if (pending) {
      const gatewayStarted = telemetry.routingProcessingStart;
      await pending;
      telemetry.excludeRoutingProcessing(gatewayStarted);
    }
    batchContent = undefined;
  }

  async function handleStreamChunk(chunk: Uint8Array, isTerminal: boolean) {
    if (moderation) {
      const result = await moderation.consume(chunk, isTerminal);
      observedOutputChars += result.chars;
      if (result.blocked) {
        blockedEarly = true;
        return;
      }
      for (const frame of result.output) {
        approvedOutput ||= frame.hasText || moderation.hasOutput(frame.chunk);
        await controller.enqueue(
          frame.chunk,
          frame.hasText,
          providerStream.hasTargetOutput && approvedOutput,
        );
      }
      return;
    }
    if (isTerminal) heldTerminalChunks.push(chunk);
    else await controller.enqueue(chunk);
  }

  async function emit(
    frame: ProviderStreamFrame,
    held: boolean,
    event: SSEEvent,
    finalStep: boolean,
    adapted?: Record<string, unknown>,
    progress = providerStream.targetOutput,
  ) {
    if (frame.hasSourceText) telemetry.requestTrace?.markUpstreamFirstText();
    const upstreamContent =
      frame.hasSourceContent ||
      ((stream.awaitingFirstContent || telemetry.waitingForRoutingContent) &&
        (adapted
          ? frame.chunks.length > 0 &&
            hasAdaptedStreamContent(
              adapted,
              clientProtocol,
              prepared.mergedOverrides.chatReasoningPath,
            )
          : hasSseSubstantiveContent(event, stream.tracedUpstreamProtocol ?? clientProtocol, {
              chatReasoningPath: prepared.mergedOverrides.chatReasoningPath,
            })));
    if (upstreamContent || frame.terminal) stream.confirmFirstContent();
    if (upstreamContent) telemetry.observeRoutingContent();
    if (!finalStep && frame.chunks.length && event.event !== "error") stream.confirmProbe();
    const isTerminal = finalStep || frame.terminal || held;
    const knownHasText = frame.hasTargetText
      ? frame.chunks.length === 1
        ? true
        : undefined
      : false;
    for (const chunk of frame.chunks) {
      if (!moderation) {
        if (isTerminal) heldTerminalChunks.push(chunk);
        else {
          if (knownHasText === true || (knownHasText === undefined && batchHasText === false))
            batchHasText = knownHasText;
          if (frame.hasTargetContent) batchContent = snapshotPlaintext(progress);
          (batchOut ??= []).push(chunk);
          batchBytes += chunk.byteLength;
        }
      } else {
        const gatewayStarted = telemetry.routingProcessingStart;
        await handleStreamChunk(chunk, isTerminal);
        telemetry.excludeRoutingProcessing(gatewayStarted);
        if (blockedEarly) break;
      }
    }
    if (batchOut && (batchOut.length >= 3 || batchBytes >= 1024)) await flushBatchOut();
  }

  async function processWasmEvent(ev: SSEEvent, finalStep: boolean) {
    let rawBody: Record<string, unknown> | undefined;
    if (ev.data.trimStart().startsWith("{")) {
      try {
        rawBody = parseProviderJson(ev.data) as Record<string, unknown>;
      } catch {
        rawBody = undefined;
      }
    }
    const event = ev.data === "[DONE]" && !isNamedStreamFailure(ev.event) ? "[DONE]" : ev.event;
    observeResponse(rawBody, event);
    const namedError = isNamedStreamFailure(ev.event)
      ? new GatewayError(502, "provider_stream_error", "Provider reported a stream error")
      : undefined;
    if (namedError && (!ev.data || providerStream.pluginDone)) throw namedError;
    if (!ev.data) return;
    if (providerStream.pluginDone)
      throw new GatewayError(
        502,
        "unexpected_trailing_event",
        "Provider plugin sent data after terminal completion",
      );
    const ruleMatch = evaluateErrorRules(
      upstreamStatus,
      rawBody,
      prepared.mergedOverrides.error_rules,
    );
    if (ruleMatch) {
      observeResponse(rawBody, event, ruleMatch);
      throw new UpstreamStreamError(ruleMatch, "Upstream stream reported error");
    }
    const preAdapted = wasmPrelude?.[preludeIndex];
    if (preAdapted && (preAdapted.event !== ev.event || preAdapted.data !== ev.data)) {
      throw new GatewayError(502, "invalid_upstream", "Provider stream prelude changed on replay");
    }
    const cached = preAdapted?.result;
    if (preAdapted) preludeIndex++;
    const adaptationStarted = cached ? undefined : telemetry.routingProcessingStart;
    const out =
      cached ??
      (await requireWasmHooks(prepared.wasmHooks).adaptStreamEvent(
        {
          operation,
          upstream_model: cand.route.upstream_model,
          client_protocol: clientProtocol,
          event: ev.event,
          data: ev.data,
          state: wasmState,
        },
        { tenantId: billingAccount.id, signal: streamSignal },
      ));
    telemetry.excludeRoutingProcessing(adaptationStarted);
    if (out.state !== undefined) wasmState = out.state;
    const providerError = wasmProviderError(out);
    if (providerError) {
      observeResponse(rawBody, event, providerError);
      throw new UpstreamStreamError(providerError, "Upstream stream reported error");
    }
    if (namedError) throw namedError;
    const frames = (out.chunks ?? []).map((chunk) => {
      const frame = providerStream.consumePluginChunk(
        chunk,
        stream.awaitingFirstContent || telemetry.waitingForRoutingContent,
      );
      return {
        frame,
        held: providerStream.holdTerminal,
        chunk,
        progress: snapshotPlaintext(providerStream.targetOutput),
      };
    });
    const closing = providerStream.reportPluginUsage(out.usage, out.done === true);
    for (const { frame, held, chunk, progress } of frames) {
      await emit(frame, held, ev, finalStep, chunk, progress);
      if (blockedEarly) return;
    }
    if (closing) await emit(closing, true, ev, finalStep);
  }

  function trySettleObservedStream(): Promise<boolean> | false {
    if (moderation || providerStream.failed || !stream.context.accounting.hasBusinessOutput)
      return false;
    return settleInterruptedStream(
      stream.context,
      () => providerStream.billingEvidence(),
      deliveredPlaintext(providerStream.targetOutput, delivered),
    );
  }

  try {
    if (!reader || !chunkReader) {
      throw new GatewayError(502, "empty_stream", "Upstream returned empty body");
    }
    while (true) {
      const step = await stream.read(chunkReader, () => moderation?.isBlocked() === true);
      if (!step) {
        blockedEarly = true;
        break;
      }
      if (step.done && stream.clientCancelled()) break;
      const { events, error: framingError } = decoder.read(
        step.done ? EMPTY_BYTES : step.value,
        step.done,
      );
      if (wasmStream) {
        telemetry.requestTrace?.observeUpstream(events, prepared.upstreamProtocol);
      }
      for (const event of events) {
        try {
          if (describeFailure) translating = event;
          if (wasmStream) await processWasmEvent(event, step.done);
          else {
            const frame = providerStream.consume(
              event,
              stream.awaitingFirstContent || telemetry.waitingForRoutingContent,
            );
            await emit(frame, providerStream.holdTerminal, event, step.done);
          }
          translating = undefined;
        } catch (error) {
          await flushBatchOut().catch(() => undefined);
          throw error;
        }
        if (blockedEarly) break;
      }
      if (!blockedEarly) await flushBatchOut();
      if (blockedEarly) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (framingError) {
        invalidTrailingFrame = providerStream.terminal;
        throw framingError;
      }
      if (step.done) break;
    }
    if (stream.clientCancelled()) {
      await moderation?.cancelPending();
      await stream.concludeCancelled(trySettleObservedStream);
      return;
    }
    if (!blockedEarly && !moderation?.isBlocked()) {
      if (decoder.incomplete) {
        invalidTrailingFrame = providerStream.terminal;
        throw new GatewayError(
          502,
          "stream_interrupted",
          "Upstream ended with an incomplete stream frame",
        );
      }
      if (providerStream.protocolComplete)
        telemetry.confirmUpstreamTerminal(wasmStream ? "wasm_complete" : "protocol_complete");
      providerStream.assertComplete();
    }
    const billingEvidence = providerStream.billingEvidence();
    let pendingUsage: ReturnType<typeof resolveConversationUsage> | undefined;
    const settlementUsage = () =>
      (pendingUsage ??= resolveConversationUsage(
        stream.context,
        billingEvidence,
        providerStream.observedOutput,
        true,
      ));
    const terminalUsage = async () => {
      const result = await settlementUsage();
      return result?.pendingUsage
        ? billingEvidence.usage
        : (result?.usage ?? billingEvidence.usage);
    };
    if (moderation && !holdResponsesTerminal && !blockedEarly && !moderation.isBlocked()) {
      for (const frame of providerStream.finalize(await terminalUsage())) {
        await handleStreamChunk(frame, true);
        if (blockedEarly) break;
      }
    }

    if (holdResponsesTerminal && !blockedEarly && !moderation?.isBlocked())
      holdResponsesTerminal(...providerStream.finalize(await terminalUsage()));

    if (moderation) {
      const finalMod = await moderation.finalize();
      streamPluginAudit.push(...finalMod.audit);
      if (finalMod.blocked) {
        if (!pendingUsage && billingEvidence.finalInputUsage)
          await stream.context.pricing.observeBoundUsage?.(billingEvidence.usage);
        await settleBlockedStream(stream, controller, finalMod, {
          usage: billingEvidence.usage,
          finalOutputUsage: billingEvidence.finalOutputUsage,
          requiresReportedOutput: billingEvidence.requiresReportedOutput,
          outputChars: observedOutputChars,
          outputStats: providerStream.observedOutput,
          audit: [...preRequestAudit, ...streamPluginAudit],
        });
        return;
      }
    }

    if (!moderation) heldTerminalChunks.push(...providerStream.finalize(await terminalUsage()));

    const hasOutput = providerStream.hasTargetOutput;
    const moderatedTerminal = moderation?.prepareTerminal();
    const firstTerminalOutput =
      moderatedTerminal && hasOutput && !approvedOutput
        ? moderation?.firstTerminalOutput(moderatedTerminal)
        : undefined;
    approvedOutput ||= firstTerminalOutput !== undefined;

    const settledUsage = await settlementUsage();
    if (!settledUsage) {
      await stream.failMissingUsage(controller, billingEvidence);
      return;
    }
    if (settledUsage.audit) streamPluginAudit.push(settledUsage.audit);
    await stream.complete(
      settledUsage.usage,
      streamPluginAudit.length === 0
        ? preRequestAudit
        : preRequestAudit.length === 0
          ? streamPluginAudit
          : [...preRequestAudit, ...streamPluginAudit],
      settledUsage.estimatedDimensions,
      !hasOutput || Boolean(moderation && !approvedOutput),
      settledUsage.pendingUsage,
    );
    if (moderatedTerminal) {
      for (const chunk of moderatedTerminal)
        await controller.enqueue(chunk, undefined, chunk === firstTerminalOutput);
    } else if (heldTerminalChunks.length > 1) {
      await controller.enqueue(Buffer.concat([...heldTerminalChunks]), undefined, hasOutput);
    } else {
      for (const chunk of heldTerminalChunks) await controller.enqueue(chunk, undefined, hasOutput);
    }
    telemetry.emitAccessLog(200, null);
    controller.close();
  } catch (err) {
    await moderation?.cancelPending();
    await stream.fail(err, controller, {
      estimate: () => !invalidTrailingFrame && trySettleObservedStream(),
      describe: () => describeStreamFailure(stream.context, providerStream, translating),
    });
  }
}
