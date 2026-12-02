import { GatewayError } from "@gateway/contracts";
import type { Operation } from "@gateway/kernel";
import type { ChannelRecord } from "@gateway/ledger";
import { formatProtocolError } from "@gateway/protocol";
import { IngressDenialError } from "../public-ingress.ts";
import type { TraceContext } from "../observability.ts";
import type { InferenceContext } from "./types.ts";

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
  if (error instanceof GatewayError) {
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
  return error instanceof GatewayError ? error.message : "Stream was interrupted";
}

export function isRetryableStatus(
  status: number,
): "rate_limit" | "auth_error" | "retryable" | null {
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

export function responseHeaders(
  requestId: string,
  trace: TraceContext,
  extra: Record<string, string> = {},
): Record<string, string> {
  return {
    "x-request-id": requestId,
    "x-trace-id": trace.traceId,
    traceparent: trace.traceparent,
    ...extra,
  };
}

const safeChannelHeaderNames = new WeakMap<Pick<ChannelRecord, "id" | "name">, string>();

export function channelJsonHeaders(
  requestId: string,
  trace: TraceContext,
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
  trace: TraceContext,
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

export function errorJson(
  c: InferenceContext,
  operation: Operation,
  err: unknown,
  requestId: string,
  trace: TraceContext,
): Response {
  const gw =
    err instanceof GatewayError
      ? err
      : new GatewayError(500, "internal_error", "Internal gateway error");
  const extraHeaders: Record<string, string> =
    gw instanceof IngressDenialError
      ? { "retry-after": gw.retryAfter }
      : gw.status === 429 ||
          gw.code === "plugin_capacity_unavailable" ||
          gw.code === "provider_capacity_unavailable" ||
          gw.code === "request_body_capacity_unavailable" ||
          gw.code === "upstream_capacity"
        ? { "retry-after": "1" }
        : gw.status === 408 || gw.status === 413 || gw.code === "overloaded"
          ? { connection: "close" }
          : {};
  return c.json(
    formatProtocolError(operation, gw.status, gw.code, gw.message, requestId),
    gw.status as 400,
    responseHeaders(requestId, trace, extraHeaders),
  );
}

export function sanitizeHttpErrorStatus(status: number | undefined, fallback = 400): number {
  return typeof status === "number" && Number.isInteger(status) && status >= 400 && status <= 599
    ? status
    : fallback;
}

export function parseGeminiActionPath(action: string): { model: string; stream: boolean } | null {
  const colon = action.lastIndexOf(":");
  if (colon <= 0) return null;
  const method = action.slice(colon + 1);
  if (method !== "generateContent" && method !== "streamGenerateContent") return null;
  try {
    const model = decodeURIComponent(action.slice(0, colon));
    return model ? { model, stream: method === "streamGenerateContent" } : null;
  } catch {
    return null;
  }
}

export function parseGeminiCountTokensModel(action: string): string | null {
  const colon = action.lastIndexOf(":");
  if (colon <= 0) return null;
  if (action.slice(colon + 1) !== "countTokens") return null;
  try {
    const model = decodeURIComponent(action.slice(0, colon));
    return model || null;
  } catch {
    return null;
  }
}
