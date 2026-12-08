import type { RequestFailureKind } from "@gateway/kernel";
import { ModelError, sanitizeHttpErrorStatus } from "@gateway/ai/values";
import {
  classifyUpstreamErrorSubcode,
  providerErrorStatus,
  type ProviderRetryKind,
} from "@gateway/ai";
import { GatewayError } from "@gateway/contracts";
import type { ChannelRecord } from "@gateway/ledger";
import type { PluginOutcomeKind } from "@gateway/plugin-engine";

export type TraceHeaders = { readonly traceId: string; readonly traceparent: string };

const safeChannelHeaderNames = new WeakMap<Pick<ChannelRecord, "id" | "name">, string>();

export function getHeaderValue(
  headers: Headers | Record<string, string>,
  name: string,
): string | null {
  if (headers instanceof Headers) return headers.get(name);
  return headers[name] ?? null;
}

export function upstreamFailure(
  error: unknown,
  timedOut: boolean,
): { diagnosticCode: string; metricKind: string; error: GatewayError } {
  if (error instanceof ModelError) {
    return { diagnosticCode: error.code, metricKind: error.code, error };
  }
  return timedOut
    ? {
        diagnosticCode: "upstream_timeout",
        metricKind: "timeout",
        error: new GatewayError(504, "upstream_timeout", "Upstream request timed out"),
      }
    : {
        diagnosticCode: "transport_interrupted",
        metricKind: "transport_interrupted",
        error: new GatewayError(502, "upstream_error", "Upstream connection was interrupted"),
      };
}

export function streamFailureMessage(error: unknown): string {
  return error instanceof ModelError ? error.message : "Stream was interrupted";
}

function isRetryableStatus(status: number): "rate_limit" | "auth_error" | "retryable" | null {
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 402 || status === 403) return "auth_error";
  if (
    status === 408 ||
    status === 500 ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    (status >= 520 && status <= 524) ||
    status === 529
  ) {
    return "retryable";
  }
  return null;
}

export function classifyUpstreamHttpRejection(
  status: number,
  matched?: ProviderRetryKind,
  body?: unknown,
) {
  const retryKind = matched ?? isRetryableStatus(status);
  const kind =
    !matched && (status === 408 || status === 504)
      ? "timeout"
      : (retryKind ?? (status === 400 || status === 422 ? "client_error" : "retryable"));
  const failureKind =
    kind === "timeout"
      ? "timeout"
      : (retryKind ?? (status >= 400 && status < 500 ? "client_error" : "other"));
  const subcode = classifyUpstreamErrorSubcode(status, body);
  const channelFailure =
    subcode === "upstream_quota_depleted"
      ? "quota_depleted"
      : subcode === "auth_error"
        ? "auth_error"
        : subcode === "rate_limited_429"
          ? "rate_limit"
          : retryKind === "client_error" || (status === 403 && !matched)
            ? null
            : retryKind;
  const retryRoute = channelFailure !== null && matched !== "client_error";
  const healthFailureKind: RequestFailureKind =
    channelFailure === "quota_depleted"
      ? "upstream_quota_depleted"
      : channelFailure === "rate_limit"
        ? "rate_limited_429"
        : channelFailure === "auth_error"
          ? "auth_error"
          : failureKind === "timeout"
            ? "first_content_timeout"
            : channelFailure || status >= 500
              ? "upstream_5xx"
              : "client_error";
  return { kind, channelFailure, failureKind, healthFailureKind, retryRoute } as const;
}

export function responseHeaders(
  requestId: string,
  trace: TraceHeaders,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "x-request-id": requestId,
    "x-trace-id": trace.traceId,
    traceparent: trace.traceparent,
    ...extra,
  };
}

export function channelJsonHeaders(
  requestId: string,
  trace: TraceHeaders,
  channel: Pick<ChannelRecord, "id" | "name">,
  droppedFields: readonly string[],
): Record<string, string> {
  let name = safeChannelHeaderNames.get(channel);
  if (name === undefined) {
    name = /[^\x20-\x7e\xa0-\xff]/.test(channel.name) ? channel.id : channel.name;
    safeChannelHeaderNames.set(channel, name);
  }
  if (droppedFields.length === 0) {
    return {
      "x-request-id": requestId,
      "x-trace-id": trace.traceId,
      traceparent: trace.traceparent,
      "x-gateway-channel": name,
      "content-type": "application/json",
    };
  }
  return {
    "x-request-id": requestId,
    "x-trace-id": trace.traceId,
    traceparent: trace.traceparent,
    "x-gateway-channel": name,
    "content-type": "application/json",
    "x-gateway-dropped-fields": droppedFields.join(","),
  };
}

export function channelResponseHeaders(
  requestId: string,
  trace: TraceHeaders,
  channel: Pick<ChannelRecord, "id" | "name">,
  extra: Record<string, string>,
): Record<string, string> {
  let name = safeChannelHeaderNames.get(channel);
  if (name === undefined) {
    name = /[^\x20-\x7e\xa0-\xff]/.test(channel.name) ? channel.id : channel.name;
    safeChannelHeaderNames.set(channel, name);
  }
  const out: Record<string, string> = {
    "x-request-id": requestId,
    "x-trace-id": trace.traceId,
    traceparent: trace.traceparent,
    "x-gateway-channel": name,
  };
  for (const k in extra) out[k] = extra[k]!;
  return out;
}

const providerRejection = {
  client_error: ["upstream_client_error", "Upstream rejected the request"],
  rate_limit: ["upstream_rate_limited", "Upstream rate limit exceeded"],
  auth_error: ["upstream_auth_error", "Upstream authentication failed"],
  retryable: ["upstream_error", "Upstream request failed"],
} as const satisfies Record<ProviderRetryKind, readonly [string, string]>;

export function classifyRequestFailureKind(
  code: string | null,
  status?: number,
): RequestFailureKind | null {
  if (!code) return null;
  switch (code) {
    case "upstream_connect":
    case "upstream_dns":
    case "upstream_tls":
    case "upstream_unreachable":
      return "connect_error";
    case "upstream_timeout":
    case "upstream_not_dispatched":
      return "first_content_timeout";
    case "upstream_stream_idle_timeout":
    case "stream_interrupted":
    case "transport_interrupted":
    case "stream_truncated":
    case "empty_stream":
      return "stream_interrupted";
    case "upstream_rate_limited":
      return "rate_limited_429";
    case "channel_saturated":
      return "channel_saturated";
    case "upstream_auth_error":
      return "auth_error";
    case "supplier_insufficient_balance":
    case "supplier_unavailable":
      return "supplier_funding_failed";
    case "invalid_upstream":
    case "invalid_upstream_json":
    case "invalid_upstream_usage":
    case "usage_alias_conflict":
    case "unexpected_trailing_event":
    case "provider_stream_error":
    case "upstream_stream_error":
      return "logical_stream_error";
    case "client_aborted":
      return "client_aborted";
    case "content_blocked":
      return "moderation_blocked";
    case "insufficient_balance":
    case "key_spend_limit_exceeded":
    case "member_allocation_insufficient":
      return "customer_budget_rejected";
    case "upstream_client_error":
      return "client_error";
    case "upstream_error":
    case "upstream_failed":
    case "upstream_capacity":
    case "provider_plugin_unavailable":
    case "provider_adapter_failed":
      return "upstream_5xx";
    default:
      if (status === 499) return "client_aborted";
      if (status !== undefined && status >= 400 && status < 500 && status !== 429)
        return "client_error";
      return null;
  }
}

export function upstreamRejection(
  kind: ProviderRetryKind | "timeout",
  message?: string,
): GatewayError {
  if (kind === "timeout") {
    return new GatewayError(504, "upstream_timeout", message ?? "Upstream request timed out");
  }
  const [code, fallback] = providerRejection[kind];
  return new GatewayError(providerErrorStatus(kind), code, message ?? fallback);
}

function adaptiveThinkingMessage(model: string): string | undefined {
  if (!/^[a-z0-9-]{1,80}$/.test(model)) return;
  return `${model} requires adaptive thinking; omit thinking or use thinking.type=adaptive and output_config.effort`;
}

export function publicAdaptiveThinkingMessage(
  detail: { code: string; summary?: string } | undefined,
  model: string,
): string | undefined {
  if (detail?.code !== "adaptive_thinking_required") return;
  const message = adaptiveThinkingMessage(model);
  if (message && detail.summary === message)
    return "This model requires adaptive thinking. Omit thinking or use thinking.type=adaptive and output_config.effort.";
}

export function describeKnownInferenceError(body: unknown, model: string) {
  if (!body || typeof body !== "object" || !("error" in body)) return;
  const error = body.error;
  if (!error || typeof error !== "object" || !("message" in error)) return;
  if (error.message === "Internal error, please try again later") {
    return { code: "upstream_internal_error", summary: error.message };
  }
  const summary = adaptiveThinkingMessage(model);
  if (summary && error.message === summary) return { code: "adaptive_thinking_required", summary };
}

export function classifyPluginBlock(
  outcomeKind: PluginOutcomeKind | undefined,
  httpStatus: number | undefined,
  safeMessage: string | undefined,
): {
  isContentDecision: boolean;
  status: number;
  code: string;
  message: string;
  extraHeaders: Record<string, string>;
} {
  const kind = outcomeKind ?? "content_decision";
  if (kind === "host_capacity") {
    return {
      isContentDecision: false,
      status: 503,
      code: "plugin_capacity_unavailable",
      message: safeMessage ?? "Plugin runtime capacity unavailable",
      extraHeaders: { "retry-after": "1" },
    };
  }
  if (kind === "plugin_fault") {
    return {
      isContentDecision: false,
      status: 500,
      code: "plugin_execution_failed",
      message: safeMessage ?? "Plugin execution failed",
      extraHeaders: {},
    };
  }
  return {
    isContentDecision: true,
    status: sanitizeHttpErrorStatus(httpStatus, 400),
    code: "content_blocked",
    message: safeMessage ?? "Content blocked by moderation policy",
    extraHeaders: {},
  };
}

const RETRY_AFTER_HTTP_DATE =
  /^(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun),\s\d{2}\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{4}\s\d{2}:\d{2}:\d{2}\sGMT|(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday),\s\d{2}-(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)-\d{2}\s\d{2}:\d{2}:\d{2}\sGMT|(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s(?:\d{2}|\s\d)\s\d{2}:\d{2}:\d{2}\s\d{4})$/i;

export function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const milliseconds = Number(trimmed) * 1000;
    return Number.isFinite(milliseconds) ? Math.round(milliseconds) : undefined;
  }
  if (!RETRY_AFTER_HTTP_DATE.test(trimmed)) return undefined;
  const ts = Date.parse(trimmed);
  if (Number.isFinite(ts)) {
    return Math.max(0, ts - Date.now());
  }
  return undefined;
}
