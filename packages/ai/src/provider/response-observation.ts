import { optionalObject } from "../values/errors.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";
import {
  finishReason,
  isNamedStreamFailure,
  isResponsesTerminalEvent,
} from "../protocol/finish.ts";
import { numberLiteral } from "../protocol/json.ts";
import { countHostedToolOutputs } from "../protocol/usage-tool-outputs.ts";
import { getAtPath, type MatchedProviderError } from "./declarative.ts";
import { assertSafeFieldPath } from "./guards.ts";

export type ProviderFinishObservation = {
  index?: number;
  reason: string;
  category?: "stop" | "length" | "tool_calls" | "content_filter";
};

export type ProviderResponseObservation = {
  upstream_response_id?: string;
  upstream_service_tier?: string;
  upstream_pricing_attributes?: Record<string, string>;
  upstream_hosted_tool_calls?: number;
  upstream_response_status?: string;
  upstream_business_code?: string;
  terminal_event?: string;
  finish_reasons?: ProviderFinishObservation[];
  provider_error?: {
    code?: string;
    type?: string;
    retry_kind?: MatchedProviderError["retry_kind"];
    rule_index?: number;
    summary?: string;
    source: "header" | "body" | "event";
  };
};

function hasCredentialShape(value: string): boolean {
  return /^(?:sk(?:_[A-Za-z0-9_-]{43}|-[A-Za-z0-9_-]{20,})$|(?:sk|pk|rk)_(?:live|test)_[A-Za-z0-9_-]+$|sess[_-][A-Za-z0-9_-]{20,}$|eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.|Bearer[:_-]|gh[pousr]_|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[A-Z0-9]{16}$|AIza[A-Za-z0-9_-]{35}$)/i.test(
    value,
  );
}

export function providerReconciliationId(value: string | null): string | undefined {
  return value && /^[A-Za-z0-9_.:/-]{1,256}$/.test(value) && !hasCredentialShape(value)
    ? value
    : undefined;
}

export function providerReconciliationIdFromBody(
  body: unknown,
  path: readonly string[],
): string | undefined {
  const key = path.at(-1);
  if (key === undefined) return undefined;
  const parent = getAtPath(body, path.slice(0, -1));
  if (parent === null || typeof parent !== "object") return undefined;
  const value = getAtPath(parent, [key]);
  if (typeof value !== "number") return safeProviderIdentifier(value, 256);
  const literal = numberLiteral(parent, key);
  if (literal !== undefined) {
    return /^(?:0|[1-9][0-9]*)$/.test(literal) ? safeProviderIdentifier(literal, 256) : undefined;
  }
  return Number.isSafeInteger(value) && value >= 0 ? String(value) : undefined;
}

export function safeProviderIdentifier(value: unknown, maxLength = 128): string | undefined {
  if (typeof value === "number" && Number.isSafeInteger(value)) return String(value);
  return typeof value === "string" &&
    value.length <= maxLength &&
    /^[A-Za-z0-9_.:/-]+$/.test(value) &&
    !value.includes("://") &&
    !hasCredentialShape(value)
    ? value
    : undefined;
}

function observedFinish(
  protocol: Protocol,
  value: unknown,
  index?: number,
): ProviderFinishObservation | undefined {
  const reason = safeProviderIdentifier(value);
  if (!reason) return undefined;
  let category: ProviderFinishObservation["category"];
  try {
    category = finishReason(protocol, reason);
  } catch {
    category = undefined;
  }
  return { reason, ...(index !== undefined && { index }), ...(category && { category }) };
}

function finishObservations(
  protocol: Operation,
  body: Record<string, unknown>,
  response: Record<string, unknown>,
): ProviderFinishObservation[] {
  if (protocol === "responses" || protocol === "messages") {
    const value =
      protocol === "responses"
        ? optionalObject(response.incomplete_details).reason
        : (body.stop_reason ?? optionalObject(body.delta).stop_reason);
    const finish = observedFinish(protocol, value);
    return finish ? [finish] : [];
  }
  if (protocol !== "chat" && protocol !== "completions" && protocol !== "gemini") return [];
  const entries = protocol === "gemini" ? body.candidates : body.choices;
  const finishes: ProviderFinishObservation[] = [];
  if (Array.isArray(entries)) {
    for (let i = 0; i < Math.min(entries.length, 32); i++) {
      const entry = optionalObject(entries[i]);
      const index =
        typeof entry.index === "number" && Number.isSafeInteger(entry.index) && entry.index >= 0
          ? entry.index
          : i;
      const finish =
        protocol === "gemini"
          ? observedFinish("gemini", entry.finishReason, index)
          : observedFinish("chat", entry.finish_reason, index);
      if (finish) finishes.push(finish);
    }
  }
  if (protocol === "gemini") {
    const blocked = observedFinish("gemini", optionalObject(body.promptFeedback).blockReason);
    if (blocked) finishes.push(blocked);
  }
  return finishes;
}

function isProviderBusinessError(statusCode: unknown): boolean {
  return statusCode !== undefined && statusCode !== 0 && statusCode !== "0";
}

export function providerTaskQueryError(
  body: Record<string, unknown>,
  taskFailurePath: string | undefined,
): { code?: string } | undefined {
  if (body.type === "error" || (body.error && !taskFailurePath?.startsWith("error."))) {
    const code = safeProviderIdentifier(optionalObject(body.error).code);
    return code ? { code } : {};
  }
  const businessCode = optionalObject(body.base_resp).status_code;
  if (taskFailurePath !== "base_resp.status_code" && isProviderBusinessError(businessCode)) {
    const code = safeProviderIdentifier(businessCode);
    return code ? { code } : {};
  }
  return undefined;
}

export function observeProviderResponse(
  protocol: Operation,
  body: Record<string, unknown> | undefined,
  event: string | undefined,
  codePath?: string,
  matchedError?: MatchedProviderError,
  httpRejected = false,
): ProviderResponseObservation {
  const fields = body ?? {};
  const response = protocol === "responses" ? optionalObject(fields.response ?? fields) : fields;
  const error = optionalObject(response.error ?? fields.error);
  const eventType = safeProviderIdentifier(fields.type ?? event);
  const failureEvent = isNamedStreamFailure(eventType) || isNamedStreamFailure(event);
  const minimaxStatus = optionalObject(fields.base_resp).status_code;
  const configuredCode = codePath
    ? safeProviderIdentifier(getAtPath(fields, assertSafeFieldPath(codePath)))
    : undefined;
  const businessCode = configuredCode ?? safeProviderIdentifier(minimaxStatus);
  const minimaxError = isProviderBusinessError(minimaxStatus);
  const errorContext = Boolean(
    matchedError ||
    failureEvent ||
    httpRejected ||
    response.error ||
    fields.error ||
    minimaxError ||
    statusIsFailure(response.status),
  );
  const providerCode =
    safeProviderIdentifier(matchedError?.code) ??
    safeProviderIdentifier(
      error.code ?? error.status ?? (failureEvent || httpRejected ? fields.code : undefined),
    ) ??
    (errorContext ? businessCode : undefined);
  const errorType = safeProviderIdentifier(error.type);
  const finish = finishObservations(protocol, fields, response);
  const id = safeProviderIdentifier(
    response.id ?? fields.responseId ?? optionalObject(fields.message).id,
  );
  const status =
    typeof response.status === "string" &&
    ["queued", "in_progress", "completed", "incomplete", "cancelled", "failed", "error"].includes(
      response.status,
    )
      ? response.status
      : undefined;
  const terminal =
    event === undefined
      ? "response_body"
      : event === "[DONE]" ||
          eventType === "message_stop" ||
          failureEvent ||
          isResponsesTerminalEvent(eventType)
        ? failureEvent
          ? eventType && isNamedStreamFailure(eventType)
            ? eventType
            : "error"
          : (eventType ?? "[DONE]")
        : undefined;
  const observedError = Boolean(providerCode || errorType || errorContext);
  return {
    ...(id && { upstream_response_id: id }),
    ...(status && { upstream_response_status: status }),
    ...(businessCode && { upstream_business_code: businessCode }),
    ...((terminal || observedError) && { terminal_event: terminal ?? "provider_error" }),
    ...(finish.length && { finish_reasons: finish }),
    ...(observedError && {
      provider_error: {
        ...(providerCode && { code: providerCode }),
        ...(errorType && { type: errorType }),
        ...(matchedError && { retry_kind: matchedError.retry_kind }),
        ...(matchedError?.rule_index !== undefined && { rule_index: matchedError.rule_index }),
        source: event === undefined ? "body" : "event",
      },
    }),
  };
}

export function observedProviderServiceTier(
  protocol: Operation,
  body: Record<string, unknown> | undefined,
): string | undefined {
  if (!body || (protocol !== "chat" && protocol !== "responses")) return undefined;
  const response = protocol === "responses" ? optionalObject(body.response ?? body) : body;
  const tier = response.service_tier;
  if (typeof tier === "string" && tier !== "auto" && /^[a-z][a-z0-9_-]{0,31}$/.test(tier))
    return tier;
}

export function createResponsesHostedToolObserver() {
  const slots = new Set<number>();
  const ids = new Set<string>();
  return (body: Record<string, unknown> | undefined, event?: string): number | undefined => {
    if (!body) return;
    const output = optionalObject(body.response).output ?? body.output;
    const type = body.type ?? event;
    const lifecycle = type === "response.output_item.added" || type === "response.output_item.done";
    if (!lifecycle && !Array.isArray(output)) return;
    if (lifecycle && countHostedToolOutputs([body.item], ids).invocations) {
      const index = body.output_index;
      if (typeof index === "number" && Number.isSafeInteger(index) && index >= 0) slots.add(index);
    }
    const reported = Array.isArray(output) ? countHostedToolOutputs(output, ids).invocations : 0;
    return Math.max(reported, slots.size, ids.size);
  };
}

export function observedMessagePricingAttributes(
  body: Record<string, unknown> | undefined,
  previous?: Record<string, string>,
): Record<string, string> | undefined {
  let attributes = previous;
  for (const source of [optionalObject(body?.message).usage, body?.usage]) {
    if (!source) continue;
    const usage = optionalObject(source);
    for (const key of ["speed", "inference_geo"]) {
      const raw = usage[key];
      if (typeof raw !== "string" || !/^[a-z0-9_-]{1,64}$/i.test(raw)) continue;
      const value = raw.toLowerCase();
      const prior = attributes?.[key];
      if (value === "not_available" || value === prior || prior === "!conflict") continue;
      attributes = { ...attributes, [key]: prior === undefined ? value : "!conflict" };
    }
  }
  return attributes;
}

function statusIsFailure(status: unknown): boolean {
  return status === "failed" || status === "error";
}
