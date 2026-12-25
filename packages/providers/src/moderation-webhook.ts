import { GatewayError, readBounded, type FastUpstreamResult } from "@gateway/contracts";
import { createTransport, type TransportOptions } from "@gateway/runtime";

export type ModerationFailurePolicy = "fail_open" | "fail_closed";

export type ModerationWebhookConfig = {
  readonly url: string;
  readonly timeoutMs?: number | undefined;
  readonly failurePolicy?: ModerationFailurePolicy | undefined;
  readonly headers?: Readonly<Record<string, string>> | undefined;
  readonly maxResponseBytes?: number | undefined;
  readonly allowPrivate?: boolean | undefined;
  readonly privateCidrs?: readonly string[] | undefined;
};

export type ModerationWebhookRequest = {
  readonly request_id: string;
  readonly stage: "request" | "response";
  readonly model: string;
  readonly operation: string;
  readonly organization_id?: string | undefined;
  readonly text: string;
};

export type ModerationWebhookDecision =
  | {
      readonly action: "allow";
      readonly fail_open_bypassed?: boolean | undefined;
      readonly fault_code?: string | undefined;
    }
  | {
      readonly action: "redact";
      readonly text: string;
    }
  | {
      readonly action: "block";
      readonly rule_code: string;
      readonly http_status: number;
      readonly message: string;
      readonly fault?: boolean | undefined;
    };

export type ModerationWebhookClient = {
  check(input: ModerationWebhookRequest, signal?: AbortSignal): Promise<ModerationWebhookDecision>;
  close(): void;
};

const DEFAULT_TIMEOUT_MS = 1_500;
const DEFAULT_MAX_RESPONSE_BYTES = 262_144;
const HOP_BY_HOP_HEADERS = new Set([
  "host",
  "content-length",
  "transfer-encoding",
  "connection",
  "keep-alive",
  "te",
  "upgrade",
  "proxy-connection",
  "content-type",
]);
const utf8Decoder = new TextDecoder();

function sanitizeWebhookHeaders(
  headers?: Readonly<Record<string, string>>,
): Record<string, string> {
  const out: Record<string, string> = {};
  if (headers) {
    for (const [key, value] of Object.entries(headers)) {
      if (HOP_BY_HOP_HEADERS.has(key.toLowerCase())) continue;
      out[key] = value;
    }
  }
  out["content-type"] = "application/json";
  return out;
}

function failDecision(
  policy: ModerationFailurePolicy,
  faultCode: string,
): ModerationWebhookDecision {
  if (policy === "fail_open") {
    return {
      action: "allow",
      fail_open_bypassed: true,
      fault_code: faultCode,
    };
  }
  return {
    action: "block",
    rule_code: faultCode,
    http_status: 503,
    message: "Moderation service unavailable",
    fault: true,
  };
}

function parseWebhookBody(
  rawText: string,
  policy: ModerationFailurePolicy,
): ModerationWebhookDecision {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return failDecision(policy, "moderation_invalid_json");
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return failDecision(policy, "moderation_invalid_reply");
  }
  const body = parsed as Record<string, unknown>;
  const rawAction = typeof body.action === "string" ? body.action.toLowerCase() : "";
  if (rawAction === "allow" || rawAction === "pass") {
    return { action: "allow" };
  }
  if ((rawAction === "redact" || rawAction === "transform") && typeof body.text === "string") {
    return { action: "redact", text: body.text };
  }
  if (rawAction === "block") {
    const status =
      typeof body.http_status === "number" &&
      Number.isInteger(body.http_status) &&
      body.http_status >= 400 &&
      body.http_status <= 599
        ? body.http_status
        : 400;
    const ruleCode =
      typeof body.rule_code === "string" && body.rule_code.length > 0
        ? body.rule_code
        : "moderation_blocked";
    const message =
      typeof body.message === "string" && body.message.length > 0
        ? body.message
        : typeof body.safe_message === "string" && body.safe_message.length > 0
          ? body.safe_message
          : "Content blocked by moderation policy";
    return {
      action: "block",
      rule_code: ruleCode,
      http_status: status,
      message,
    };
  }
  return failDecision(policy, "moderation_invalid_reply");
}

async function decodeFastResult(
  result: FastUpstreamResult,
  maxBytes: number,
  signal: AbortSignal,
): Promise<{ status: number; text: string }> {
  if (result.fast) {
    if (result.body.byteLength > maxBytes) {
      throw new GatewayError(413, "body_too_large", "Moderation response exceeded size limit");
    }
    return {
      status: result.status,
      text: result.body.byteLength === 0 ? "" : utf8Decoder.decode(result.body),
    };
  }
  const { response } = result;
  if (response.status < 200 || response.status >= 300) {
    void response.body?.cancel().catch(() => undefined);
    return { status: response.status, text: "" };
  }
  const bytes = await readBounded(response.body, maxBytes, signal);
  return {
    status: response.status,
    text: bytes.byteLength === 0 ? "" : utf8Decoder.decode(bytes),
  };
}

export function createModerationWebhookClient(
  config: ModerationWebhookConfig,
  transportOptions?: TransportOptions,
): ModerationWebhookClient {
  const endpointUrl = new URL(config.url);
  const timeoutMs = Math.max(1, Math.trunc(config.timeoutMs ?? DEFAULT_TIMEOUT_MS));
  const failurePolicy: ModerationFailurePolicy = config.failurePolicy ?? "fail_closed";
  const maxResponseBytes = Math.max(
    1024,
    Math.trunc(config.maxResponseBytes ?? DEFAULT_MAX_RESPONSE_BYTES),
  );
  const allowPrivate = config.allowPrivate ?? false;
  const privateCidrs = config.privateCidrs ?? [];
  const headers = sanitizeWebhookHeaders(config.headers);
  const transport = createTransport(64, transportOptions);

  return {
    async check(
      input: ModerationWebhookRequest,
      signal?: AbortSignal,
    ): Promise<ModerationWebhookDecision> {
      signal?.throwIfAborted();
      const controller = new AbortController();
      let timedOut = false;
      const timer = setTimeout(() => {
        timedOut = true;
        controller.abort(new Error("moderation_timeout"));
      }, timeoutMs);
      const onCallerAbort = () => controller.abort(signal?.reason);
      signal?.addEventListener("abort", onCallerAbort, { once: true });

      try {
        const result = await transport.fetchFast(
          endpointUrl,
          {
            method: "POST",
            headers,
            body: JSON.stringify(input),
            signal: controller.signal,
            dispatchDeadline: performance.now() + timeoutMs,
          },
          allowPrivate,
          privateCidrs,
        );
        signal?.throwIfAborted();
        const { status, text } = await decodeFastResult(
          result,
          maxResponseBytes,
          controller.signal,
        );
        if (status < 200 || status >= 300) {
          return failDecision(failurePolicy, `moderation_http_${status}`);
        }
        return parseWebhookBody(text, failurePolicy);
      } catch (error) {
        if (signal?.aborted) throw error;
        if (timedOut) {
          return failDecision(failurePolicy, "moderation_timeout");
        }
        if (error instanceof GatewayError) {
          return failDecision(failurePolicy, error.code);
        }
        return failDecision(failurePolicy, "moderation_network_error");
      } finally {
        clearTimeout(timer);
        signal?.removeEventListener("abort", onCallerAbort);
      }
    },
    close() {
      transport.close();
    },
  };
}
