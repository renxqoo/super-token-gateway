import { enableStreamTokenizer } from "./stream-tokenizer.ts";
import { GatewayError, optionalObject } from "@gateway/contracts";
import type { Protocol, Usage } from "@gateway/kernel";
import type { PluginAuditEntry } from "@gateway/ledger";
import {
  invokeWasmProviderStreamEvent,
  WasmCapacityError,
  WasmPluginFaultError,
} from "@gateway/plugin-engine";
import {
  encodeSSE,
  formatProtocolSseError,
  hasChatToolDelta,
  StreamTranslator,
  validateUsageObject,
} from "@gateway/protocol";
import type { PlaintextStats, SSEEvent } from "@gateway/protocol";
import { createResponsesModeration } from "../responses-moderation.ts";
import { createStreamChunkReader, createTerminalBuffer } from "../stream-relay.ts";
import type { StreamWriter } from "../stream-relay.ts";
import type { StreamAliasedUsage } from "../upstream-payload.ts";
import { observeClientChunkPlaintext, translateProviderFrame } from "./provider-stream.ts";
import { buildTextDeltaSse, splitSseChunkText } from "../upstream-stream.ts";
import { classifyPluginBlock } from "./policy.ts";
import {
  buildModerationUsageFallback,
  canEstimateStreamSettlementError,
  streamUsageForSettlement,
} from "./usage.ts";
import {
  readStreamBillingEvidence,
  resolveStreamUsage,
  settleInterruptedStream,
} from "./interrupted-stream-settlement.ts";
import { channelFailureKind } from "./telemetry.ts";
import type { WasmPrelude } from "./stream-prelude.ts";
import type { StreamResponse } from "./attempt-response.ts";

const EMPTY_BYTES = new Uint8Array(0);

export async function relayConversationStream(
  stream: StreamResponse,
  controller: StreamWriter,
  chunkReader: ReturnType<typeof createStreamChunkReader> | null,
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  clientProtocol: Protocol,
  wasmPrelude: WasmPrelude | undefined,
) {
  const {
    context: {
      request: { deps, state, operation, requestId, snap, billingAccount, model },
      accounting,
      telemetry,
      attempt,
      resources,
      pluginSignal,
      candidate: cand,
      customer: candBilling,
      prepared,
      preRequestAudit,
      chars,
      describeFailure,
      describeEventFailure,
      latencyMs,
      startedAt,
      observeAttemptSuccess,
      observeAttemptFailure,
    },
    streamSignal,
    settle,
    clientCancelled,
    confirmStreamProbe,
    markProbeDone,
  } = stream;
  const provider = prepared.resolvedProvider;
  const wasmProvider =
    provider.kind === "WASM" && provider.config.hooks.includes("adapt_stream_event")
      ? provider
      : null;
  const translator = wasmProvider
    ? null
    : new StreamTranslator(
        prepared.upstreamProtocol!,
        clientProtocol,
        prepared.usageDialect,
        model.name,
      );
  if (translator && cand.route.adapter_overrides?.tokenizer)
    enableStreamTokenizer(stream.context, translator.observedOutput);
  const decoder = prepared.streamFraming.createDecoder();
  let streamAliasUsage: StreamAliasedUsage | undefined;
  let translating: SSEEvent | undefined;
  let wasmState = "";
  let wasmUsage: Usage | undefined;
  let wasmTerminal = false;
  let wasmResponsesEnded = false;
  let wasmFinalOutputUsage = false;
  let wasmLastReportedOutput: string | undefined;
  const wasmObservedOutput: PlaintextStats = { asciiChars: 0, nonAsciiChars: 0, chunks: 0 };
  let streamId: string | undefined;
  const getStreamId = () => (streamId ??= `gen_${requestId.replaceAll("-", "")}`);
  const steps = cand.route.plugin_pipeline;
  const hasPlugins =
    steps.length > 0 &&
    (deps.pluginEngine.hasActiveHook("on_stream_chunk", steps, snap.plugins) ||
      deps.pluginEngine.hasActiveHook("on_stream_end", steps, snap.plugins));
  const openContentSession = () =>
    deps.pluginEngine.createStreamSession(
      steps,
      snap.plugins,
      {
        request_id: requestId,
        billing_account_id: billingAccount.id,
        model: model.name,
        operation,
      },
      () => attempt.abort(new Error("moderation_blocked")),
      streamSignal,
    );
  const session = hasPlugins && clientProtocol !== "responses" ? openContentSession() : null;
  const responsesModeration =
    hasPlugins && clientProtocol === "responses"
      ? createResponsesModeration(openContentSession)
      : null;
  const heldApprovedChunks = session ? createTerminalBuffer() : null;
  const heldTerminalChunks = createTerminalBuffer();
  const streamPluginAudit: PluginAuditEntry[] = [];
  let observedOutputChars = 0;
  let activeTextBlockIndex = -1;
  let streamFailed = false;
  let invalidTrailingFrame = false;
  let blockedEarly = false;

  async function handleStreamChunk(chunk: Uint8Array, isTerminal: boolean) {
    if (responsesModeration) {
      const result = await responsesModeration.consume(chunk, isTerminal);
      observedOutputChars += result.chars;
      if (result.blocked) {
        blockedEarly = true;
        return;
      }
      if (result.rendered) await controller.enqueue(result.rendered, result.hasText);
      return;
    }
    if (wasmProvider && isTerminal) {
      heldTerminalChunks.push(chunk);
      return;
    }
    if (!session || clientProtocol === "responses") {
      if (isTerminal) heldTerminalChunks.push(chunk);
      else await controller.enqueue(chunk);
      return;
    }
    const split = splitSseChunkText(chunk, clientProtocol, !wasmProvider);
    if (!wasmProvider && clientProtocol === "messages" && split.anthropicBlock) {
      if (split.anthropicBlock.kind === "text_start") {
        activeTextBlockIndex = split.anthropicBlock.index;
      } else if (
        split.anthropicBlock.kind === "block_stop" &&
        split.anthropicBlock.index === activeTextBlockIndex
      ) {
        heldTerminalChunks.push(chunk);
        return;
      }
    }
    if (split.text === null) {
      if (isTerminal) heldTerminalChunks.push(chunk);
      else await controller.enqueue(chunk, split.hasOtherText);
      return;
    }
    observedOutputChars += split.text.length;
    const mod = await session.push(split.text);
    if (mod.blocked) {
      blockedEarly = true;
      return;
    }
    if (mod.emit.length > 0) {
      const rendered = buildTextDeltaSse(
        clientProtocol,
        model.name,
        mod.emit,
        getStreamId(),
        activeTextBlockIndex >= 0 ? activeTextBlockIndex : 0,
      );
      if (isTerminal) heldApprovedChunks!.push(rendered);
      else await controller.enqueue(rendered, true);
    }
    if (split.remainder) {
      if (isTerminal) heldTerminalChunks.push(split.remainder);
      else await controller.enqueue(split.remainder, split.remainderHasText ?? false);
    }
  }

  async function processWasmEvent(
    wasmProvider: Extract<typeof provider, { kind: "WASM" }>,
    ev: SSEEvent,
  ) {
    if (!ev.data) return;
    if (wasmTerminal)
      throw new GatewayError(
        502,
        "unexpected_trailing_event",
        "Provider plugin sent data after terminal completion",
      );
    const cached =
      wasmPrelude?.event === ev.event && wasmPrelude.data === ev.data
        ? wasmPrelude.result
        : undefined;
    wasmPrelude = undefined;
    const adaptationStarted = cached ? undefined : telemetry.routingProcessingStart;
    const out =
      cached ??
      (await invokeWasmProviderStreamEvent({
        executor: deps.wasmExecutor,
        plugin: wasmProvider.plugin,
        config: wasmProvider.config,
        tenantId: billingAccount.id,
        signal: streamSignal,
        ...(deps.config.pluginSigningPublicKeyPem
          ? { signingPublicKeyPem: deps.config.pluginSigningPublicKeyPem }
          : {}),
        input: {
          operation,
          upstream_model: cand.route.upstream_model,
          client_protocol: clientProtocol,
          event: ev.event,
          data: ev.data,
          state: wasmState,
        },
      }));
    telemetry.excludeRoutingProcessing(adaptationStarted);
    if (out.state !== undefined) wasmState = out.state;
    if (out.retry_kind) {
      telemetry.recordAttemptFailure(
        "upstream_stream_error",
        out.retry_kind,
        describeEventFailure?.(ev.data) ?? describeFailure?.(),
      );
      throw new GatewayError(
        out.retry_kind === "rate_limit" ? 429 : 502,
        "upstream_stream_error",
        out.error_message ?? "Upstream stream reported error",
      );
    }
    let outputChanged = false;
    for (const chunk of out.chunks ?? []) {
      if (observeClientChunkPlaintext(wasmObservedOutput, clientProtocol, chunk))
        outputChanged = true;
    }
    if (outputChanged && wasmUsage) {
      delete wasmUsage.output_tokens;
      delete wasmUsage.reasoning_tokens;
      wasmFinalOutputUsage = false;
    }
    if (out.chunks?.length) confirmStreamProbe();
    if (out.usage !== undefined) {
      const validated = validateUsageObject(out.usage);
      if (
        !out.done &&
        validated.input_tokens === "0" &&
        (validated.cached_input_tokens ?? wasmUsage?.cached_input_tokens ?? "0") === "0"
      )
        delete validated.input_tokens;
      if (validated.output_tokens !== undefined) {
        if (
          wasmLastReportedOutput !== undefined &&
          BigInt(validated.output_tokens) < BigInt(wasmLastReportedOutput)
        ) {
          throw new GatewayError(
            502,
            "usage_alias_conflict",
            "Provider cumulative plugin output usage regressed",
          );
        }
        wasmLastReportedOutput = validated.output_tokens;
      }
      wasmUsage = { ...wasmUsage, ...validated };
      if (out.done && validated.output_tokens !== undefined) wasmFinalOutputUsage = true;
    }
    for (const chunkObj of out.chunks ?? []) {
      if (
        telemetry.waitingForRoutingContent &&
        clientProtocol === "chat" &&
        Array.isArray(chunkObj.choices)
      ) {
        for (const choice of chunkObj.choices) {
          const delta = optionalObject(optionalObject(choice).delta);
          if (
            (typeof delta.content === "string" && delta.content.length > 0) ||
            (typeof delta.refusal === "string" && delta.refusal.length > 0) ||
            hasChatToolDelta(delta)
          ) {
            telemetry.observeRoutingContent();
            break;
          }
        }
      }
      const evName =
        clientProtocol === "messages" && typeof chunkObj.type === "string"
          ? chunkObj.type
          : undefined;
      const encoded = encodeSSE(chunkObj, evName);
      const terminal =
        (clientProtocol === "responses" &&
          ["response.completed", "response.incomplete"].includes(String(chunkObj.type))) ||
        (clientProtocol === "messages" && chunkObj.type === "message_stop");
      if (responsesModeration) {
        if (wasmResponsesEnded) {
          throw new GatewayError(
            502,
            "invalid_upstream",
            "Responses adapter sent an event after completion",
          );
        }
        wasmResponsesEnded = terminal;
      }
      const gatewayStarted = telemetry.routingProcessingStart;
      await handleStreamChunk(encoded, terminal);
      telemetry.excludeRoutingProcessing(gatewayStarted);
      if (blockedEarly) break;
    }
    wasmTerminal ||= out.done === true;
  }

  function translateEvent(translator: StreamTranslator, ev: SSEEvent) {
    if (describeFailure) translating = ev;
    const { frame: translated, aliases } = translateProviderFrame(
      stream.context,
      translator,
      ev,
      streamAliasUsage,
    );
    translating = undefined;
    streamAliasUsage = aliases;
    return translated;
  }

  function readBillingEvidence() {
    if (translator) return readStreamBillingEvidence(translator, streamAliasUsage);
    if (wasmFinalOutputUsage && wasmUsage?.output_tokens === "0" && wasmObservedOutput.chunks > 0)
      throw new GatewayError(
        502,
        "usage_alias_conflict",
        "Final zero plugin usage conflicts with streamed output",
      );
    return {
      usage: streamUsageForSettlement(wasmUsage, wasmFinalOutputUsage),
      finalOutputUsage: wasmFinalOutputUsage,
    };
  }

  function trySettleObservedStream(): Promise<boolean> | false {
    if (hasPlugins || translator?.failed) return false;
    return settleInterruptedStream(
      stream.context,
      readBillingEvidence,
      translator?.observedOutput ?? wasmObservedOutput,
    );
  }

  try {
    if (!reader || !chunkReader) {
      throw new GatewayError(502, "empty_stream", "Upstream returned empty body");
    }
    while (true) {
      let step: Awaited<ReturnType<typeof chunkReader.read>>;
      const awaitingUpstream = !streamSignal.aborted;
      try {
        step = await chunkReader.read();
      } catch (readErr) {
        if (session?.isBlocked() || responsesModeration?.isBlocked()) {
          blockedEarly = true;
          break;
        }
        if (
          awaitingUpstream &&
          streamSignal.aborted &&
          streamSignal.reason === stream.durationTimeout &&
          !clientCancelled() &&
          !pluginSignal.aborted &&
          !resources.interrupted(true)
        ) {
          telemetry.noteRoutingOutcome("failed");
        }
        throw readErr;
      }
      if (step.done && clientCancelled()) break;
      const events = step.done ? decoder.feed(EMPTY_BYTES, true) : decoder.feed(step.value);
      if (wasmProvider) {
        telemetry.requestTrace?.observeUpstream(events, prepared.upstreamProtocol);
      }
      let batchOut: Uint8Array[] | undefined;
      let batchBytes = 0;
      let batchHasText = false;
      const flushBatchOut = async () => {
        if (!batchOut || batchOut.length === 0) return;
        const out = batchOut.length === 1 ? batchOut[0]! : Buffer.concat(batchOut, batchBytes);
        const hasText = batchHasText;
        batchOut = undefined;
        batchBytes = 0;
        batchHasText = false;
        const pending = controller.enqueue(out, hasText);
        if (pending) {
          const gatewayStarted = telemetry.routingProcessingStart;
          await pending;
          telemetry.excludeRoutingProcessing(gatewayStarted);
        }
      };
      for (const event of events) {
        if (wasmProvider) {
          await processWasmEvent(wasmProvider, event);
        } else if (translator) {
          let translated: ReturnType<StreamTranslator["consume"]>;
          try {
            translated = translateEvent(translator, event);
          } catch (error) {
            await flushBatchOut().catch(() => undefined);
            throw error;
          }
          if (translated.hasSourceText) telemetry.requestTrace?.markUpstreamFirstText();
          if (translated.hasSourceContent) telemetry.observeRoutingContent();
          if (!step.done && translated.chunks.length && event.event !== "error")
            confirmStreamProbe();
          const isTerminal = step.done || translated.terminal || translator.holdTerminal;
          const knownHasText =
            !session && !responsesModeration ? Boolean(translated.hasTargetText) : undefined;
          for (const chunk of translated.chunks) {
            if (!session && !responsesModeration) {
              if (isTerminal) heldTerminalChunks.push(chunk);
              else {
                if (knownHasText) batchHasText = true;
                (batchOut ??= []).push(chunk);
                batchBytes += chunk.byteLength;
                if (batchOut.length >= 3 || batchBytes >= 1024) {
                  await flushBatchOut();
                }
              }
            } else {
              const gatewayStarted = telemetry.routingProcessingStart;
              await handleStreamChunk(chunk, isTerminal);
              telemetry.excludeRoutingProcessing(gatewayStarted);
              if (blockedEarly) break;
            }
          }
        }
        if (blockedEarly) break;
      }
      if (!blockedEarly) await flushBatchOut();
      if (blockedEarly) {
        await reader.cancel().catch(() => undefined);
        break;
      }
      if (step.done) break;
    }
    if (clientCancelled()) {
      await (session?.cancelPending() ?? responsesModeration?.cancelPending());
      if (!(await trySettleObservedStream())) {
        await accounting.finalizeHold("unknown");
      }
      telemetry.emitAccessLog(499, "client_aborted");
      return;
    }
    if (!blockedEarly && !session?.isBlocked() && !responsesModeration?.isBlocked()) {
      if (decoder.incomplete) {
        invalidTrailingFrame = translator?.terminal ?? wasmTerminal;
        throw new GatewayError(
          502,
          "stream_interrupted",
          "Upstream ended with an incomplete stream frame",
        );
      }
      if (translator) translator.assertComplete();
      else if (!wasmTerminal) {
        throw new GatewayError(
          502,
          "stream_interrupted",
          "Provider stream ended without a terminal event",
        );
      }
    }
    const { usage: combinedStreamUsage, finalOutputUsage } = readBillingEvidence();

    if (session || responsesModeration) {
      const finalMod = responsesModeration
        ? await responsesModeration.finalize()
        : await session!.finalize();
      streamPluginAudit.push(...finalMod.audit);
      if (finalMod.blocked) {
        const classified = classifyPluginBlock(
          finalMod.outcome_kind,
          finalMod.http_status,
          finalMod.safe_message,
        );
        const effectiveChargePolicy = classified.isContentDecision
          ? finalMod.charge_policy
          : "PLATFORM_ABSORB";
        if (classified.isContentDecision) {
          telemetry.moderationBlocked();
        }
        const limits = accounting.heldLimits;
        const modUsage = buildModerationUsageFallback(
          combinedStreamUsage,
          chars ?? 0,
          observedOutputChars,
          {
            preparedBody: prepared.body,
            outputStats: translator ? translator.observedOutput : wasmObservedOutput,
            customerPrice: candBilling.price,
            supplierPrice: cand.costPrice,
            customerPricing: state.pricingOf(candBilling.price),
            supplierPricing: state.pricingOf(cand.costPrice),
            ...(candBilling.customerSnapshot
              ? { customerSnapshot: candBilling.customerSnapshot }
              : {}),
            ...(candBilling.supplierSnapshot
              ? { supplierSnapshot: candBilling.supplierSnapshot }
              : {}),
            authorizedHostedTools: candBilling.meteredAllowedHostedTools ?? null,
            heldCustomerAtoms: limits.customerAtoms,
            heldSupplierAtoms: limits.supplierAtoms,
          },
        );
        if (modUsage) {
          const commitRes = await settle({
            usage: modUsage,
            plugin_audit: [...preRequestAudit, ...streamPluginAudit],
            charge_policy: effectiveChargePolicy,
            moderation_blocked: true,
          });
          if (!classified.isContentDecision) {
            deps.metrics.recordPlatformAbsorb(billingAccount.id, commitRes.supplier_cost_atoms);
          }
        } else {
          await accounting.finalizeHold("unknown");
        }
        markProbeDone();
        observeAttemptSuccess(latencyMs);
        telemetry.emitAccessLog(classified.status, finalMod.rule_code ?? classified.code);
        await controller.enqueue(
          formatProtocolSseError(
            operation,
            classified.status,
            classified.code,
            classified.message,
            requestId,
            finalMod.rule_code ? { rule_code: finalMod.rule_code } : undefined,
          ),
        );
        controller.close();
        return;
      }
      if (clientProtocol !== "responses" && finalMod.emit.length > 0) {
        const chunk = buildTextDeltaSse(
          clientProtocol,
          model.name,
          finalMod.emit,
          getStreamId(),
          activeTextBlockIndex >= 0 ? activeTextBlockIndex : 0,
        );
        if (wasmProvider) await controller.enqueue(chunk, true);
        else heldApprovedChunks!.push(chunk);
      }
    }

    if (translator) {
      const finalFrames = translator.finalize();
      if (responsesModeration) responsesModeration.holdTerminal(...finalFrames);
      else heldTerminalChunks.push(...finalFrames);
    } else if (clientProtocol === "chat") {
      heldTerminalChunks.push(encodeSSE("[DONE]"));
    }

    const moderatedTerminal = responsesModeration?.prepareTerminal(requestId);

    const settledUsage = await resolveStreamUsage(
      stream.context,
      { usage: combinedStreamUsage, finalOutputUsage },
      translator?.observedOutput ?? wasmObservedOutput,
      true,
    );
    const usage = settledUsage?.usage;
    const estimatedSettlement = settledUsage?.estimated;
    if (!usage) {
      streamFailed = true;
      deps.metrics.recordUpstreamError(cand.channel.name, "missing_usage");
      markProbeDone();
      observeAttemptFailure("retryable", undefined, performance.now() - startedAt);
      await accounting.finalizeHold("unknown");
      telemetry.emitAccessLog(502, "invalid_upstream_usage");
      await controller.enqueue(
        formatProtocolSseError(
          operation,
          502,
          "invalid_upstream_usage",
          "Stream finished without usage metadata",
          requestId,
        ),
      );
      controller.close();
      return;
    }

    if (settledUsage?.audit) streamPluginAudit.push(settledUsage.audit);
    telemetry.noteRoutingOutcome("complete");
    await settle({
      usage,
      plugin_audit:
        streamPluginAudit.length === 0
          ? preRequestAudit
          : preRequestAudit.length === 0
            ? streamPluginAudit
            : [...preRequestAudit, ...streamPluginAudit],
      charge_policy: "CHARGE_CUSTOMER",
      moderation_blocked: false,
      ...(clientCancelled() && !stream.durationTimeout ? { allowAfterClientAbort: true } : {}),
    });
    if (estimatedSettlement) telemetry.noteEstimatedUsage();

    markProbeDone();
    observeAttemptSuccess(latencyMs);
    if (heldApprovedChunks) {
      for (const chunk of heldApprovedChunks) {
        await controller.enqueue(chunk, true);
      }
    }
    if (moderatedTerminal) {
      for (const chunk of moderatedTerminal) await controller.enqueue(chunk);
    } else if (heldTerminalChunks.length > 1) {
      await controller.enqueue(Buffer.concat([...heldTerminalChunks]));
    } else {
      for (const chunk of heldTerminalChunks) await controller.enqueue(chunk);
    }
    telemetry.emitAccessLog(200, null);
    controller.close();
  } catch (err) {
    await (session?.cancelPending() ?? responsesModeration?.cancelPending());
    const abortedByClient = clientCancelled();
    const localFault = err instanceof WasmCapacityError || err instanceof WasmPluginFaultError;
    const status =
      err instanceof WasmCapacityError ? 503 : err instanceof GatewayError ? err.status : 502;
    const code =
      err instanceof WasmCapacityError
        ? "provider_capacity_unavailable"
        : err instanceof WasmPluginFaultError
          ? "provider_plugin_fault"
          : err instanceof GatewayError
            ? err.code
            : "stream_interrupted";
    if (accounting.isSettled) {
      if (abortedByClient) {
        telemetry.emitAccessLog(499, "client_aborted");
        return;
      }
      telemetry.emitAccessLog(status, code);
      try {
        controller.close();
      } catch {
        void 0;
      }
      return;
    }
    if (!streamFailed) {
      const settledByEstimate =
        !localFault && !invalidTrailingFrame && canEstimateStreamSettlementError(code)
          ? await trySettleObservedStream()
          : false;
      if (!settledByEstimate) {
        await accounting.finalizeHold("unknown");
      }
      if (
        !abortedByClient &&
        !streamSignal.aborted &&
        !localFault &&
        code !== "ledger_commit_failed"
      ) {
        const details =
          code === "provider_stream_error" && translating
            ? (describeEventFailure?.(translating.data) ?? describeFailure?.())
            : undefined;
        telemetry.recordAttemptFailure(code, channelFailureKind(code), details);
        deps.metrics.recordUpstreamError(cand.channel.name, "stream_interrupted");
        markProbeDone();
        observeAttemptFailure("retryable", undefined, performance.now() - startedAt);
      }
    }
    if (abortedByClient) {
      telemetry.emitAccessLog(499, "client_aborted");
      return;
    }
    if (localFault && !streamSignal.aborted) telemetry.recordAttemptFailure(code);
    telemetry.emitAccessLog(status, code);
    try {
      const message = err instanceof Error ? err.message : "Stream failed";
      await controller.enqueue(formatProtocolSseError(operation, status, code, message, requestId));
      controller.close();
    } catch {
      void 0;
    }
  }
}
