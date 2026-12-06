import type { Operation } from "@gateway/ai/values";
import type { InferenceAttemptWrite, InferenceRequestLog } from "@gateway/ledger";

export type RecordInferenceRequest = (
  record: InferenceRequestLog,
  attempts?: readonly InferenceAttemptWrite[],
) => void;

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
    diagnostics: {
      outcome: "failed",
      client_http_status: response.status,
      client_transport: "http",
      terminal_error_code: error.code,
    },
  });
  return response;
}
