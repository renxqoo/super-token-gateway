import type { Operation } from "@gateway/kernel";
import type { InferenceRequestLog } from "@gateway/ledger";

export type RecordInferenceRequest = (record: InferenceRequestLog) => void;

export function logErrorCode(code: string | null): string | null {
  return code && !/^[a-z0-9_.:-]{1,80}$/i.test(code) ? "request_failed" : code;
}

const publicGatewayMessages = new Set([
  "API key cannot access this model",
  "API key cannot invoke this operation",
  "API key has expired",
  "API key role cannot invoke models",
  "Billing account is disabled",
  "Billing account rate limit exceeded",
  "Client disconnected",
  "Client IP address is not permitted",
  "Gateway configuration is stale",
  "Invalid API key",
  "Missing API key",
  "Missing model",
  "Model or operation is unavailable",
  "No healthy channel available for this model",
  "Request body must be valid UTF-8",
  "Upstream connection was interrupted",
  "Upstream request timed out",
]);

export function logGatewayErrorMessage(message: string): string | null {
  return publicGatewayMessages.has(message) ? message : null;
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

export function recordIngressRejection(
  record: RecordInferenceRequest,
  operation: Operation,
  started: number,
  response: Response,
  error: { code: string; message: string },
): Response {
  const requestId = response.headers.get("x-request-id")!;
  record({
    request_id: requestId,
    billing_request_id: null,
    billing_account_id: null,
    api_key_id: null,
    enterprise_member_id: null,
    model: null,
    channel: null,
    operation,
    started_at: new Date(performance.timeOrigin + started).toISOString(),
    duration_ms: Math.round(performance.now() - started),
    status: response.status,
    error_code: error.code,
    error_message: error.message,
    attempts: [],
  });
  return response;
}
