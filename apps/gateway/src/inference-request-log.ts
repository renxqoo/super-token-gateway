import { ModelError, type Operation } from "@gateway/ai/values";
import { formatProtocolError } from "@gateway/ai";
import type {
  InferenceAttemptWrite,
  InferenceRequestDiagnostic,
  InferenceRequestLog,
} from "@gateway/ledger";
import { clientAddress, type Lifecycle } from "@gateway/runtime";
import { fastUuid } from "./proxy-state.ts";

export type RecordInferenceRequest<Result = void> = (
  record: InferenceRequestLog,
  attempts?: readonly InferenceAttemptWrite[],
) => Result;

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

export type PublicRequestLog = {
  trackDelivery?: boolean;
  deliveryFailed?: boolean;
  successTerminal?: boolean;
  confirmDelivery?: (completed: boolean) => Promise<void>;
  readonly id: string;
  readonly started: number;
  record: RecordInferenceRequest;
  completion?: Promise<void>;
  reviewUnconfirmedDelivery?: () => Promise<void>;
  error?: { code: string; message: string };
  identity?: { billingAccountId: string; apiKeyId: string; memberId: string | null };
};

const publicRequests = new WeakMap<Request, PublicRequestLog>();

export function publicRequestLog(request: Request): PublicRequestLog | undefined {
  return publicRequests.get(request);
}

export type PublicRequestLogRoute = {
  operation: string;
  protocol: Operation;
  probe?: boolean;
  gatewayHttp?: InferenceRequestDiagnostic["gateway_http"];
};

export type RequestLogMode = "sync" | "async" | "errors_only";

function isNotableAttemptDiagnostic(diagnostic: InferenceAttemptWrite): boolean {
  const d = diagnostic.details;
  if (
    d.order > 1 ||
    d.reconciliation_reason !== undefined ||
    d.gateway_error !== undefined ||
    d.provider_error !== undefined ||
    d.adapted_provider_error !== undefined ||
    d.legacy_error !== undefined ||
    d.settlement_estimate !== undefined ||
    d.usage_outside_authorization !== undefined ||
    d.response_body_limit !== undefined ||
    d.upstream_protocol_complete === false ||
    d.response_body_complete === false ||
    (d.upstream_status !== undefined && d.upstream_status >= 400) ||
    (d.reservation_policy !== undefined && d.reservation_policy.clamp_reasons.length > 0)
  ) {
    return true;
  }
  const usage = d.billing_usage;
  return (
    usage !== undefined &&
    (usage.status !== "complete" ||
      usage.source === "estimated" ||
      usage.source === "observed_partial" ||
      usage.partial_observation === true)
  );
}

function shouldRecordInErrorsOnlyMode(
  row: InferenceRequestLog,
  attempts: readonly InferenceAttemptWrite[] | undefined,
  log: PublicRequestLog,
): boolean {
  if (
    row.status === null ||
    row.status >= 400 ||
    Boolean(row.error_code) ||
    Boolean(row.failure_kind) ||
    row.diagnostics?.outcome === "cancelled" ||
    row.diagnostics?.outcome === "failed" ||
    Boolean(log.error) ||
    Boolean(log.deliveryFailed) ||
    Boolean(log.trackDelivery) ||
    row.attempts.length > 1 ||
    row.attempts.some((a) => Boolean(a.error_code) || (a.status !== null && a.status >= 400)) ||
    (attempts !== undefined && attempts.length > 1)
  ) {
    return true;
  }
  return attempts !== undefined && attempts.some(isNotableAttemptDiagnostic);
}

export function createPublicRequestLogging(
  writer: {
    start: (row: InferenceRequestLog) => Promise<void>;
    record: RecordInferenceRequest<Promise<void>>;
    cancelBeforeDelivery: (requestId: string) => Promise<void>;
  },
  lifecycle: Lifecycle,
  trustedProxyCidrs: readonly string[],
  decorateError?: (request: Request, response: Response) => Response,
  mode: RequestLogMode = "sync",
) {
  return async function logPublicRequest(
    request: Request,
    route: PublicRequestLogRoute,
    dispatch: () => Response | Promise<Response>,
    peerAddress?: string | (() => string | undefined),
  ): Promise<Response> {
    if (publicRequests.has(request)) return dispatch();
    let ip: string | null = null;
    try {
      const peer = typeof peerAddress === "function" ? peerAddress() : peerAddress;
      const address = clientAddress(
        peer,
        request.headers.get("x-forwarded-for"),
        trustedProxyCidrs,
      );
      ip = address?.split("%", 1)[0] ?? null;
    } catch {
      ip = null;
    }
    let recorded = false;
    let backgroundWrite = mode === "async" || Boolean(route.probe);
    let rawCompletion: Promise<void> | undefined;
    let trackedCompletion = false;
    let skippedEntry:
      | { row: InferenceRequestLog; attempts: readonly InferenceAttemptWrite[] | undefined }
      | undefined;
    const trackBackground = (write: Promise<void>) => {
      if (trackedCompletion) return;
      trackedCompletion = true;
      lifecycle.track(write.catch(() => undefined));
    };
    const scheduleWrite = (
      row: InferenceRequestLog,
      attempts?: readonly InferenceAttemptWrite[],
    ) => {
      const write = writer.record({ ...row, client_ip: ip }, attempts);
      rawCompletion = write;
      trackedCompletion = false;
      if (backgroundWrite) {
        trackBackground(write);
        log.completion = write.catch(() => undefined);
      } else {
        log.completion = write;
      }
    };
    const log: PublicRequestLog = {
      id: fastUuid(),
      started: performance.now(),
      record: (row, attempts) => {
        recorded = true;
        if (mode === "errors_only" && !shouldRecordInErrorsOnlyMode(row, attempts, log)) {
          skippedEntry = { row, attempts };
          return;
        }
        skippedEntry = undefined;
        scheduleWrite(row, attempts);
      },
    };
    publicRequests.set(request, log);
    try {
      const entry: InferenceRequestLog = {
        request_id: log.id,
        client_ip: ip,
        billing_request_id: null,
        billing_account_id: null,
        api_key_id: null,
        enterprise_member_id: null,
        operation: route.operation,
        started_at: new Date(performance.timeOrigin + log.started).toISOString(),
        duration_ms: 0,
        status: null,
        model: null,
        channel: null,
        error_code: null,
        error_message: null,
        attempts: [],
      };
      const errorResponse = (status: number, code: string, message: string) => {
        log.error = { code, message };
        const response = Response.json(
          formatProtocolError(route.protocol, status, code, message, log.id),
          {
            status,
            headers: { "x-request-id": log.id },
          },
        );
        return decorateError?.(request, response) ?? response;
      };
      if (mode === "sync" && !route.probe) {
        let guard;
        try {
          guard = lifecycle.enterCallback(() => {});
        } catch {
          return errorResponse(503, "overloaded", "Gateway admission capacity reached");
        }
        try {
          await writer.start(entry);
        } catch {
          return errorResponse(503, "request_log_unavailable", "Gateway request log unavailable");
        } finally {
          guard.release();
        }
      }

      let response: Response;
      try {
        response = request.signal.aborted
          ? errorResponse(499, "client_aborted", "Client disconnected")
          : await dispatch();
      } catch (error) {
        response = request.signal.aborted
          ? errorResponse(499, "client_aborted", "Client disconnected")
          : error instanceof ModelError
            ? errorResponse(error.status, error.code, error.message)
            : errorResponse(500, "internal_error", "Internal gateway error");
      }

      const sse = response.headers.get("content-type")?.startsWith("text/event-stream");
      if (sse) {
        backgroundWrite = true;
        if (rawCompletion) trackBackground(rawCompletion);
      }
      if (!recorded && !sse) {
        const cancelled = request.signal.aborted || response.status === 499;
        const code = cancelled
          ? "client_aborted"
          : (log.error?.code ?? (response.status === 404 ? "not_found" : null));
        log.record({
          ...entry,
          billing_account_id: log.identity?.billingAccountId ?? null,
          api_key_id: log.identity?.apiKeyId ?? null,
          enterprise_member_id: log.identity?.memberId ?? null,
          duration_ms: Math.round(performance.now() - log.started),
          status: cancelled ? 499 : response.status,
          error_code: logErrorCode(code),
          error_message: log.error ? logGatewayErrorMessage(log.error.message) : null,
          diagnostics: {
            outcome: cancelled ? "cancelled" : response.status >= 400 ? "failed" : "succeeded",
            client_http_status: cancelled ? null : response.status,
            client_transport: "http",
            ...(route.gatewayHttp && { gateway_http: route.gatewayHttp }),
            ...(code && !cancelled && { terminal_error_code: logErrorCode(code)! }),
          },
        });
      }
      if (!route.probe && !sse && mode !== "async" && rawCompletion) await rawCompletion;
      if (request.signal.aborted && log.reviewUnconfirmedDelivery) {
        const cancelLog = async () => {
          if (sse || !response.ok) return;
          if (rawCompletion) {
            await rawCompletion;
            await writer.cancelBeforeDelivery(log.id);
            return;
          }
          const base = skippedEntry?.row ?? {
            ...entry,
            billing_account_id: log.identity?.billingAccountId ?? null,
            api_key_id: log.identity?.apiKeyId ?? null,
            enterprise_member_id: log.identity?.memberId ?? null,
            duration_ms: Math.round(performance.now() - log.started),
          };
          const write = writer.record(
            {
              ...base,
              client_ip: ip,
              status: 499,
              error_code: "client_aborted",
              error_message: "Client disconnected",
              failure_kind: "client_aborted",
              diagnostics: {
                client_transport: base.diagnostics?.client_transport ?? "http",
                ...base.diagnostics,
                outcome: "cancelled",
                client_http_status: null,
              },
            },
            skippedEntry?.attempts,
          );
          rawCompletion = write;
          log.completion = write;
          await write;
        };
        const [logged, reviewed] = await Promise.allSettled([
          cancelLog(),
          log.reviewUnconfirmedDelivery(),
        ]);
        if (logged.status === "rejected") {
          if (reviewed.status === "rejected") throw reviewed.reason;
          throw logged.reason;
        }
        await log.confirmDelivery?.(false);
        return errorResponse(499, "client_aborted", "Client disconnected");
      }
      if (log.trackDelivery) {
        if (!response.ok || request.signal.aborted) {
          log.deliveryFailed = true;
          await log.confirmDelivery?.(false);
        } else response = observeDownstream(response, log, request.signal);
      }
      if (response.headers.has("x-request-id")) return response;
      const headers = new Headers(response.headers);
      headers.set("x-request-id", log.id);
      return new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers,
      });
    } finally {
      publicRequests.delete(request);
    }
  };
}

function observeDownstream(response: Response, log: PublicRequestLog, signal: AbortSignal) {
  if (!response.body || !response.ok) return response;
  const reader = response.body.getReader();
  let finished = false;
  async function finish(success: boolean) {
    if (finished) return;
    finished = true;
    signal.removeEventListener("abort", abort);
    const completed = success && !signal.aborted && log.successTerminal === true;
    if (!completed) log.deliveryFailed = true;
    await log.confirmDelivery?.(completed);
  }
  function abort() {
    void finish(false);
  }
  signal.addEventListener("abort", abort, { once: true });
  const body = new ReadableStream<Uint8Array>(
    {
      async pull(controller) {
        try {
          const { done, value } = await reader.read();
          if (!done) controller.enqueue(value);
          else {
            controller.close();
            await finish(true);
          }
        } catch (error) {
          await finish(false);
          controller.error(error);
        }
      },
      async cancel(reason) {
        await Promise.all([finish(false), reader.cancel(reason)]);
      },
    },
    { highWaterMark: 0 },
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers: response.headers,
  });
}
