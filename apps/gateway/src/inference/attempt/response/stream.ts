import { type Protocol, isConversationalOperation } from "@gateway/ai/values";
import { SSEParser, type ProviderStream, type SSEEvent } from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import { createStreamChunkReader, createStreamRelay, type StreamWriter } from "../stream-relay.ts";
import { describeStreamFailure, openProviderStream } from "./provider-stream.ts";
import { channelResponseHeaders } from "./http.ts";
import type { AttemptContext } from "../host.ts";
import { respondClientAborted } from "../outcome.ts";
import type { WasmPrelude } from "./stream-prelude.ts";
import {
  deliveredPlaintext,
  snapshotPlaintext,
  resolveConversationUsage,
  settleInterruptedStream,
} from "./stream-settlement.ts";
import { openBufferedStreamAttempt, openRelayedStreamAttempt } from "./stream-attempt.ts";
import { relayMediaStream } from "./media-stream.ts";
import { relayConversationStream } from "./conversation-stream.ts";

const EMPTY_BODY = new Uint8Array(0);

function createBufferedWriter() {
  const chunks: Uint8Array[] = [];
  let bytes = 0;
  return {
    get length() {
      return chunks.length;
    },
    enqueue(chunk: Uint8Array) {
      chunks.push(chunk);
      bytes += chunk.byteLength;
    },
    close() {},
    body(): Uint8Array {
      if (chunks.length === 0) return EMPTY_BODY;
      if (chunks.length === 1) return chunks[0]!;
      return Buffer.concat(chunks, bytes);
    },
  };
}

function relayOptions(
  context: AttemptContext,
  stream: Pick<
    ReturnType<typeof openRelayedStreamAttempt>,
    "signal" | "cancel" | "clientCancelled" | "abortedFrame" | "end"
  >,
): Parameters<typeof createStreamRelay>[1] {
  const { telemetry, accounting } = context;
  return {
    signal: stream.signal,
    cancel: stream.cancel,
    fail: async () => {
      await accounting.finalizeHold("unknown");
      if (stream.clientCancelled()) telemetry.emitAccessLog(499, "client_aborted");
      else telemetry.emitAccessLog(502, "upstream_stream_interrupted");
    },
    abortedFrame: stream.abortedFrame,
    finish: stream.end,
    onBusinessOutput: (chunk, progress) => {
      if (progress || !accounting.hasBusinessOutput)
        context.resources.onDelivery(chunk, () => {
          accounting.noteBusinessOutput();
          progress?.();
        });
    },
    ...(telemetry.requestTrace && telemetry.trackFirstText
      ? {
          onEnqueued: telemetry.requestTrace.observeEnqueued,
          onFirstTextEnqueued: telemetry.requestTrace.markFirstTextEnqueued,
        }
      : {}),
  };
}

async function respondToFastBufferedSse(
  context: AttemptContext,
  fastSseBody: Uint8Array,
  headers: Record<string, string>,
): Promise<Response> {
  const {
    request: { operation },
    resources,
    telemetry,
    accounting,
    pluginSignal,
    preRequestAudit,
    describeFailure,
  } = context;
  const stream = openBufferedStreamAttempt(context);
  telemetry.noteClientSse("buffered");
  const interrupted = () =>
    stream.durationTimeout() !== undefined ||
    pluginSignal.aborted ||
    resources.serverInterrupted(true);
  const out = createBufferedWriter();
  let invalidTrailingFrame = false;
  let translating: SSEEvent | undefined;
  let providerStream: ProviderStream | undefined;
  let sawFirstText = false;
  let prefix: ReturnType<typeof snapshotPlaintext> | undefined;
  let handedOff = false;
  function partialResponse(finish: (writer: StreamWriter) => Promise<unknown>) {
    const body = out.body();
    const relay = createStreamRelay(
      async (writer) => {
        const progress = Promise.withResolvers<void>();
        const abort = () => progress.resolve();
        stream.signal.addEventListener("abort", abort, { once: true });
        try {
          await writer.enqueue(body, sawFirstText, () => progress.resolve());
          await progress.promise;
        } finally {
          stream.signal.removeEventListener("abort", abort);
        }
        await finish(writer);
      },
      relayOptions(context, stream),
    );
    handedOff = true;
    return new Response(relay, { status: 200, headers });
  }
  const respond = (traced: boolean) => {
    const body = out.body();
    if (traced && telemetry.requestTrace && telemetry.trackFirstText) {
      if (sawFirstText) telemetry.requestTrace.markFirstTextEnqueued();
      if (body.byteLength > 0) telemetry.requestTrace.observeEnqueued(body);
    }

    return new Response(body as BodyInit, { status: 200, headers });
  };
  const stop = () => {
    const traced = out.length > 0;
    out.enqueue(stream.stopFrame(true));
    return respond(traced);
  };
  try {
    if (pluginSignal.aborted) {
      await accounting.finalizeHold("unknown");
      return stop();
    }
    const parser = new SSEParser();
    const translator = (providerStream = openProviderStream(context, operation as Protocol, false));
    const { events, error: framingError } = parser.read(fastSseBody, true);
    const terminalChunks: Uint8Array[] = [];
    for (let i = 0; i < events.length; i++) {
      const event = events[i]!;
      if (describeFailure) translating = event;
      const translated = translator.consume(event, telemetry.waitingForRoutingContent);
      translating = undefined;
      if (translated.hasSourceText) telemetry.requestTrace?.markUpstreamFirstText();
      if (translated.hasSourceContent) telemetry.observeRoutingContent();
      if (translated.hasTargetText) sawFirstText = true;
      if (translated.chunks.length && event.event !== "error") stream.confirmProbe();
      const isTerminal = translated.terminal || translator.holdTerminal;
      for (let j = 0; j < translated.chunks.length; j++) {
        const chunk = translated.chunks[j]!;
        if (isTerminal) terminalChunks.push(chunk);
        else {
          if (translated.hasTargetContent) prefix = snapshotPlaintext(translator.targetOutput);
          out.enqueue(chunk);
        }
      }
    }
    if (framingError) {
      invalidTrailingFrame = translator.terminal;
      throw framingError;
    }
    if (parser.incomplete) {
      invalidTrailingFrame = translator.terminal;
      throw new GatewayError(
        502,
        "stream_interrupted",
        "Upstream ended with an incomplete stream frame",
      );
    }
    if (translator.protocolComplete) telemetry.confirmUpstreamTerminal("protocol_complete");
    translator.assertComplete();
    const evidence = translator.billingEvidence();
    const settledUsage = await resolveConversationUsage(
      context,
      evidence,
      translator.observedOutput,
      true,
    );
    if (interrupted()) {
      await accounting.finalizeHold("unknown");
      return stop();
    }
    if (!settledUsage) {
      if (prefix && !stream.signal.aborted)
        return partialResponse((writer) => stream.failMissingUsage(writer, evidence));
      const traced = out.length > 0;
      await stream.failMissingUsage(out, evidence);
      return respond(traced);
    }
    const finalized = translator.finalize(
      settledUsage.pendingUsage ? evidence.usage : settledUsage.usage,
    );
    for (let j = 0; j < finalized.length; j++) terminalChunks.push(finalized[j]!);
    await stream.complete(
      settledUsage.usage,
      settledUsage.audit ? [...preRequestAudit, settledUsage.audit] : preRequestAudit,
      settledUsage.estimatedDimensions,
      !translator.hasTargetOutput,
      settledUsage.pendingUsage,
    );
    if (stream.clientCancelled() || interrupted()) {
      await accounting.reviewUnconfirmedDelivery();
      if (stream.clientCancelled()) return respondClientAborted(telemetry);
      return stop();
    }
    for (let j = 0; j < terminalChunks.length; j++) out.enqueue(terminalChunks[j]!);
    if (settledUsage.pendingUsage) headers["x-gateway-billing-status"] = "pending";
    const response = respond(true);
    if (translator.hasTargetOutput)
      resources.onDelivery("buffered", () => accounting.noteBusinessOutput());
    telemetry.emitAccessLog(200, null);
    return response;
  } catch (err) {
    const traced = out.length > 0;
    const fail = (writer: StreamWriter) =>
      stream.fail(err, writer, {
        estimate: () =>
          accounting.hasBusinessOutput &&
          prefix !== undefined &&
          providerStream !== undefined &&
          !providerStream.failed &&
          !invalidTrailingFrame &&
          settleInterruptedStream(
            context,
            () => providerStream!.billingEvidence(),
            deliveredPlaintext(providerStream.targetOutput, prefix),
          ),
        describe: () => describeStreamFailure(context, providerStream, translating),
      });
    if (prefix && !stream.signal.aborted && !accounting.isSettled) return partialResponse(fail);
    if (await fail(out)) return new Response(null, { status: 499 });
    return respond(traced);
  } finally {
    if (!handedOff) stream.end();
  }
}

export function respondToStream(
  context: AttemptContext,
  upstreamBody: ReadableStream<Uint8Array> | null,
  tracedUpstreamProtocol: Protocol | null,
  wasmPrelude: WasmPrelude[] | undefined,
  isWasmStreamProvider: boolean,
  baseAttemptTimeoutMs: number,
  fastSseBody?: Uint8Array,
): Response | Promise<Response> {
  const {
    request: { requestId, trace, operation },
    telemetry,
    attempt,
    candidate,
    prepared,
  } = context;
  telemetry.setStage("stream");
  let headers: Record<string, string>;
  try {
    headers = channelResponseHeaders(requestId, trace, candidate.channel, {
      "content-type": "text/event-stream; charset=utf-8",
      "cache-control": "no-cache",
      ...(prepared.droppedFields.length > 0
        ? { "x-gateway-dropped-fields": prepared.droppedFields.join(",") }
        : {}),
    });
  } catch (error) {
    attempt.abort(error);
    void upstreamBody?.cancel(error).catch(() => undefined);
    throw error;
  }
  const isConversation = isConversationalOperation(operation);
  if (
    fastSseBody !== undefined &&
    isConversation &&
    candidate.route.plugin_pipeline.length === 0 &&
    !isWasmStreamProvider &&
    !prepared.streamFraming.binary
  ) {
    return respondToFastBufferedSse(context, fastSseBody, headers);
  }
  const resolvedUpstreamBody =
    upstreamBody ?? (fastSseBody !== undefined ? new Response(fastSseBody as BodyInit).body : null);
  const stream = openRelayedStreamAttempt(context, tracedUpstreamProtocol, isConversation);
  telemetry.noteClientSse("relayed");
  const body = createStreamRelay(
    async (writer) => {
      const reader = resolvedUpstreamBody?.getReader();
      const chunkReader = reader
        ? createStreamChunkReader(
            reader,
            baseAttemptTimeoutMs,
            () => {
              if (!stream.signal.aborted) {
                telemetry.setFailureKind?.("stream_interrupted");
                telemetry.recordAttemptFailure("upstream_stream_idle_timeout", "timeout");
              }
              attempt.abort(new Error("Upstream stream exceeded its idle timeout"));
            },
            stream.signal,
          )
        : null;
      try {
        if (isConversation) {
          await relayConversationStream(
            stream,
            writer,
            chunkReader,
            reader,
            operation,
            wasmPrelude,
          );
        } else {
          await relayMediaStream(stream, writer, chunkReader);
        }
      } finally {
        chunkReader?.dispose();
        if (reader) {
          await reader.cancel().catch(() => undefined);
          reader.releaseLock();
        }
      }
    },
    relayOptions(context, stream),
  );
  return new Response(body, { status: 200, headers });
}
