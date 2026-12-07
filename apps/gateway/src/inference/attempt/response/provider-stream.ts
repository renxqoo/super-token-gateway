import type { Protocol } from "@gateway/ai/values";
import { createProviderStream, type ProviderStream, type SSEEvent } from "@gateway/ai";
import { enableStreamTokenizer } from "./stream-tokenizer.ts";
import type { AttemptContext } from "../host.ts";

export function openProviderStream(
  context: AttemptContext,
  clientProtocol: Protocol,
  pluginUsage: boolean,
): ProviderStream {
  const {
    request: { model, includeChatUsage },
    candidate,
    prepared,
    upstreamStatus,
  } = context;
  const stream = createProviderStream({
    source: (pluginUsage ? null : prepared.upstreamProtocol) ?? clientProtocol,
    target: clientProtocol,
    usageDialect: prepared.usageDialect,
    model: model.name,
    overrides: prepared.mergedOverrides,
    upstreamStatus,
    eagerInputTools: prepared.eagerInputTools,
    thinkingDisplay: prepared.thinkingDisplay,
    includeChatUsage,
    pluginUsage,
    observeTerminalUsageError: ({ code }) =>
      context.telemetry.observeAttempt({
        billing_usage: { status: code === "usage_alias_conflict" ? "conflict" : "invalid" },
      }),
    observeResponse: pluginUsage
      ? (body, event) => context.observeResponse(body, event, undefined, clientProtocol)
      : context.observeResponse,
  });
  if (candidate.route.adapter_overrides?.tokenizer)
    enableStreamTokenizer(context, stream.observedOutput);
  return stream;
}

export function describeStreamFailure(
  { describeFailure, describeEventFailure }: AttemptContext,
  stream: ProviderStream | undefined,
  event: SSEEvent | undefined,
) {
  if (stream?.failedFrame) return describeFailure?.(stream.failedFrame);
  return event && (describeEventFailure?.(event.data) ?? describeFailure?.());
}
