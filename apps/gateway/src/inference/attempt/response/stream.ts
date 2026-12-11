import { type Protocol, isConversationalOperation } from "@gateway/ai/values";
import { SSEParser, type ProviderStream, type SSEEvent } from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import { createStreamChunkReader, createStreamRelay } from "../stream-relay.ts";
import { describeStreamFailure, openProviderStream } from "./provider-stream.ts";
import { channelResponseHeaders } from "./http.ts";
import type { AttemptContext } from "../host.ts";
import { respondClientAborted } from "../outcome.ts";
import type { WasmPrelude } from "./stream-prelude.ts";
import { resolveConversationUsage, settleInterruptedStream } from "./stream-settlement.ts";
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
        else out.enqueue(chunk);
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
      const traced = out.length > 0;
      await stream.failMissingUsage(out, evidence);
      return respond(traced);
    }
    const finalized = translator.finalize(settledUsage.usage);
    for (let j = 0; j < finalized.length; j++) terminalChunks.push(finalized[j]!);
    await stream.complete(
      settledUsage.usage,
      settledUsage.audit ? [...preRequestAudit, settledUsage.audit] : preRequestAudit,
      settledUsage.estimated,
    );
    if (stream.clientCancelled()) return respondClientAborted(telemetry);
    if (interrupted()) return stop();
    for (let j = 0; j < terminalChunks.length; j++) out.enqueue(terminalChunks[j]!);
    telemetry.emitAccessLog(200, null);
    return respond(true);
  } catch (err) {
    const traced = out.length > 0;
    const clientAborted = await stream.fail(err, out, {
      estimate: () =>
        providerStream !== undefined &&
        !providerStream.failed &&
        !invalidTrailingFrame &&
        settleInterruptedStream(
          context,
          () => providerStream!.billingEvidence(),
          providerStream.observedOutput,
        ),
      describe: () => describeStreamFailure(context, providerStream, translating),
    });
    if (clientAborted) return new Response(null, { status: 499 });
    return respond(traced);
  } finally {
    stream.end();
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
    accounting,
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
    {
      signal: stream.signal,
      cancel: stream.cancel,
      fail: () => accounting.finalizeHold("unknown"),
      abortedFrame: stream.abortedFrame,
      finish: stream.end,
      ...(telemetry.requestTrace && telemetry.trackFirstText
        ? {
            onEnqueued: telemetry.requestTrace.observeEnqueued,
            onFirstTextEnqueued: telemetry.requestTrace.markFirstTextEnqueued,
          }
        : {}),
    },
  );
  return new Response(body, { status: 200, headers });
}
