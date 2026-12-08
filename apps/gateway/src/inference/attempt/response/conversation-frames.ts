import type { Protocol } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import {
  evaluateErrorRules,
  isNamedStreamFailure,
  parseProviderJson,
  requireWasmHooks,
  UpstreamStreamError,
  wasmProviderError,
  type ProviderStreamFrame,
  type SSEEvent,
} from "@gateway/ai";
import type { AttemptContext } from "../host.ts";
import { openProviderStream } from "./provider-stream.ts";

export type ConversationFrame = { frame: ProviderStreamFrame; held: boolean };

export function openConversationFrames(context: AttemptContext, clientProtocol: Protocol) {
  const { prepared, candidate, request, telemetry, upstreamStatus, observeResponse } = context;
  const binding = prepared.resolvedProvider;
  const wasm = binding.kind === "WASM" && binding.config.hooks.includes("adapt_stream_event");
  const provider = openProviderStream(context, clientProtocol, wasm);
  const decoder = prepared.streamFraming.createDecoder();
  let wasmState = "";
  let failureBody: Record<string, unknown> | undefined;

  async function adapt(event: SSEEvent, trackContent: boolean, signal: AbortSignal) {
    let rawBody: Record<string, unknown> | undefined;
    if (event.data.trimStart().startsWith("{")) {
      try {
        rawBody = parseProviderJson(event.data) as Record<string, unknown>;
      } catch {
        rawBody = undefined;
      }
    }
    const name =
      event.data === "[DONE]" && !isNamedStreamFailure(event.event) ? "[DONE]" : event.event;
    observeResponse(rawBody, name);
    const namedError = isNamedStreamFailure(event.event)
      ? new GatewayError(502, "provider_stream_error", "Provider reported a stream error")
      : undefined;
    if (namedError && (!event.data || provider.pluginDone)) throw namedError;
    if (!event.data) return [];
    if (provider.pluginDone)
      throw new GatewayError(
        502,
        "unexpected_trailing_event",
        "Provider plugin sent data after terminal completion",
      );
    const rule = evaluateErrorRules(upstreamStatus, rawBody, prepared.mergedOverrides.error_rules);
    if (rule) {
      failureBody = rawBody;
      observeResponse(rawBody, name, rule);
      throw new UpstreamStreamError(rule, "Upstream stream reported error");
    }
    const processingStarted = telemetry.routingProcessingStart;
    const result = await requireWasmHooks(prepared.wasmHooks).adaptStreamEvent(
      {
        operation: request.operation,
        upstream_model: candidate.route.upstream_model,
        client_protocol: clientProtocol,
        event: event.event,
        data: event.data,
        state: wasmState,
      },
      { tenantId: request.billingAccount.id, signal },
    );
    telemetry.excludeRoutingProcessing(processingStarted);
    if (result.state !== undefined) wasmState = result.state;
    const error = wasmProviderError(result);
    if (error) {
      failureBody = rawBody;
      observeResponse(rawBody, name, error);
      throw new UpstreamStreamError(error, "Upstream stream reported error");
    }
    if (namedError) throw namedError;
    const frames: ConversationFrame[] = [];
    for (const chunk of result.chunks ?? []) {
      const frame = provider.consumePluginChunk(chunk, trackContent);
      frames.push({ frame, held: provider.holdTerminal });
    }
    const closing = provider.reportPluginUsage(result.usage, result.done === true);
    if (closing) frames.push({ frame: closing, held: true });
    return frames;
  }

  return {
    provider,
    decoder,
    adapt: wasm ? adapt : undefined,
    get failureBody() {
      return failureBody ?? provider.failedFrame;
    },
  };
}
