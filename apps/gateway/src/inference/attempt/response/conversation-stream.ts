import { GatewayError } from "@gateway/contracts";
import type { Protocol } from "@gateway/ai/values";
import type { PluginAuditEntry } from "@gateway/ledger";
import { createTerminalBuffer, type ProviderStreamFrame, type SSEEvent } from "@gateway/ai";
import type { createStreamChunkReader, StreamWriter } from "../stream-relay.ts";
import { describeStreamFailure } from "./provider-stream.ts";
import { openConversationFrames } from "./conversation-frames.ts";
import type { ConversationOpening } from "./conversation-opening.ts";
import { openStreamReview, settleBlockedStream } from "./stream-review.ts";
import { resolveStreamUsage, settleInterruptedStream } from "./stream-settlement.ts";
import type { RelayedStreamAttempt } from "./stream-attempt.ts";

const EMPTY_BYTES = new Uint8Array(0);
const ENQUEUED = Promise.resolve();

export async function relayConversationStream(
  stream: RelayedStreamAttempt,
  controller: StreamWriter,
  chunkReader: ReturnType<typeof createStreamChunkReader> | null,
  reader: ReadableStreamDefaultReader<Uint8Array> | undefined,
  clientProtocol: Protocol,
  opening: ConversationOpening | undefined,
) {
  const { context, signal: streamSignal } = stream;
  const { telemetry, prepared, preRequestAudit, describeFailure } = context;
  const {
    provider: providerStream,
    decoder,
    adapt,
  } = opening ?? openConversationFrames(context, clientProtocol);
  let translating: SSEEvent | undefined;
  const moderation = openStreamReview(stream, clientProtocol);
  const holdResponsesTerminal = moderation?.holdTerminal;
  const heldTerminalChunks = createTerminalBuffer();
  const streamPluginAudit: PluginAuditEntry[] = [];
  let observedOutputChars = 0;
  let invalidTrailingFrame = false;
  let blockedEarly = false;
  let batchOut: Uint8Array[] | undefined;
  let batchBytes = 0;
  let batchHasText: boolean | undefined = false;

  function flushBatchOut() {
    if (!batchOut || batchOut.length === 0) return;
    const out = batchOut.length === 1 ? batchOut[0]! : Buffer.concat(batchOut, batchBytes);
    const hasText = batchHasText;
    batchOut = undefined;
    batchBytes = 0;
    batchHasText = false;
    const pending = controller.enqueue(out, hasText);
    if (pending) {
      const gatewayStarted = telemetry.routingProcessingStart;
      return pending.then(() => telemetry.excludeRoutingProcessing(gatewayStarted));
    }
    return ENQUEUED;
  }

  async function handleStreamChunk(chunk: Uint8Array, isTerminal: boolean) {
    if (moderation) {
      const result = await moderation.consume(chunk, isTerminal);
      observedOutputChars += result.chars;
      if (result.blocked) {
        blockedEarly = true;
        return;
      }
      for (const frame of result.output) await controller.enqueue(frame.chunk, frame.hasText);
      return;
    }
    if (isTerminal) heldTerminalChunks.push(chunk);
    else await controller.enqueue(chunk);
  }

  function emit(frame: ProviderStreamFrame, held: boolean, finalStep: boolean) {
    if (frame.hasSourceText) telemetry.requestTrace?.markUpstreamFirstText();
    if (frame.hasSourceContent || frame.hasDeliverableContent) stream.observeFirstContent();
    if (!finalStep && frame.chunks.length) stream.confirmProbe();
    const terminal = finalStep || frame.terminal || held;
    if (moderation) return reviewFrame(frame, terminal);
    if (terminal) {
      for (const chunk of frame.chunks) heldTerminalChunks.push(chunk);
      return;
    }
    if (frame.chunks.length === 0) return;
    if (frame.hasTargetText) {
      if (frame.chunks.length === 1) batchHasText = true;
      else if (batchHasText === false) batchHasText = undefined;
    }
    const output = (batchOut ??= []);
    for (const chunk of frame.chunks) {
      output.push(chunk);
      batchBytes += chunk.byteLength;
    }
    if (output.length >= 3 || batchBytes >= 1024) return flushBatchOut();
  }

  async function reviewFrame(frame: ProviderStreamFrame, terminal: boolean) {
    for (const chunk of frame.chunks) {
      const gatewayStarted = telemetry.routingProcessingStart;
      await handleStreamChunk(chunk, terminal);
      telemetry.excludeRoutingProcessing(gatewayStarted);
      if (blockedEarly) break;
    }
  }

  async function emitBatch(
    { events, error }: ReturnType<typeof decoder.read>,
    start: number,
    finalStep: boolean,
  ) {
    for (let i = start; i < events.length; i++) {
      const event = events[i]!;
      try {
        if (describeFailure) translating = event;
        if (adapt) {
          for (const part of await adapt(event, stream.waitingForFirstContent, streamSignal)) {
            const pending = emit(part.frame, part.held, finalStep);
            if (pending) {
              await pending;
              streamSignal.throwIfAborted();
            }
            if (blockedEarly) break;
          }
        } else {
          const frame = providerStream.consume(event, stream.waitingForFirstContent);
          const pending = emit(frame, providerStream.holdTerminal, finalStep);
          if (pending) {
            await pending;
            streamSignal.throwIfAborted();
          }
        }
        translating = undefined;
      } catch (err) {
        if (!streamSignal.aborted) await flushBatchOut()?.catch(() => undefined);
        throw err;
      }
      if (blockedEarly) return;
    }
    const pending = flushBatchOut();
    if (pending) {
      await pending;
      streamSignal.throwIfAborted();
    }
    if (error) {
      invalidTrailingFrame = providerStream.terminal;
      throw error;
    }
  }

  function decodeBatch(bytes: Uint8Array, final: boolean) {
    const batch = decoder.read(bytes, final);
    if (adapt) telemetry.requestTrace?.observeUpstream(batch.events, prepared.upstreamProtocol);
    return batch;
  }

  function trySettleObservedStream(): Promise<boolean> | false {
    if (moderation || providerStream.failed) return false;
    return settleInterruptedStream(
      stream.context,
      () => providerStream.billingEvidence(),
      providerStream.observedOutput,
    );
  }

  try {
    if (opening) {
      const finalStep = Boolean(opening.reader && opening.batch.final);
      if (opening.deferredError) {
        translating = opening.deferredError.event;
        throw opening.deferredError.error;
      }
      for (const part of opening.frames) {
        const pending = emit(part.frame, part.held, finalStep);
        if (pending) {
          await pending;
          streamSignal.throwIfAborted();
        }
        if (blockedEarly) break;
      }
      opening.frames.length = 0;
      const batch = opening.batch;
      if (!blockedEarly) await emitBatch(batch, batch.next, finalStep);
      batch.events.length = 0;
      const remainder = batch.remainder;
      delete batch.remainder;
      if (!blockedEarly && remainder)
        await emitBatch(decodeBatch(remainder, batch.final), 0, finalStep);
    } else if (!chunkReader) {
      throw new GatewayError(502, "empty_stream", "Upstream returned empty body");
    }
    if (chunkReader && !opening?.batch.final) {
      while (!blockedEarly) {
        const step = await stream.read(chunkReader, () => moderation?.isBlocked() === true);
        if (!step) {
          blockedEarly = true;
          break;
        }
        if (step.done && stream.clientCancelled()) break;
        await emitBatch(decodeBatch(step.done ? EMPTY_BYTES : step.value, step.done), 0, step.done);
        if (step.done) break;
      }
    }
    if (blockedEarly) await reader?.cancel().catch(() => undefined);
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
        telemetry.confirmUpstreamTerminal(adapt ? "wasm_complete" : "protocol_complete");
      providerStream.assertComplete();
    }
    const billingEvidence = providerStream.billingEvidence();
    let pendingUsage: ReturnType<typeof resolveStreamUsage> | undefined;
    const settlementUsage = () =>
      (pendingUsage ??= resolveStreamUsage(
        stream.context,
        billingEvidence,
        providerStream.observedOutput,
        true,
      ));
    const terminalUsage = async () => (await settlementUsage())?.usage ?? billingEvidence.usage;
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
        await settleBlockedStream(stream, controller, finalMod, {
          usage: billingEvidence.usage,
          outputChars: observedOutputChars,
          outputStats: providerStream.observedOutput,
          audit: [...preRequestAudit, ...streamPluginAudit],
        });
        return;
      }
    }

    if (!moderation) heldTerminalChunks.push(...providerStream.finalize(await terminalUsage()));

    const moderatedTerminal = moderation?.prepareTerminal();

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
      settledUsage.estimated,
    );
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
    await moderation?.cancelPending();
    await stream.fail(err, controller, {
      estimate: () => !invalidTrailingFrame && trySettleObservedStream(),
      describe: () => describeStreamFailure(stream.context, providerStream, translating),
    });
  }
}
