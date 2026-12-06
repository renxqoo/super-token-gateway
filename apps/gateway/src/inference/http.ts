import { ModelError, type Operation } from "@gateway/ai/values";
import { GatewayError } from "@gateway/contracts";
import { responseHeaders } from "./attempt/response/http.ts";
import { formatProtocolError } from "@gateway/ai";
import { IngressDenialError } from "../public-ingress.ts";
import type { TraceContext } from "../observability.ts";
import type { InferenceContext } from "./types.ts";

export function errorJson(
  c: InferenceContext,
  operation: Operation,
  err: unknown,
  requestId: string,
  trace: TraceContext,
): Response {
  const gw =
    err instanceof ModelError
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
