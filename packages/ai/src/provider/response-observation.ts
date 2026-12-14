import { optionalObject } from "../values/errors.ts";
import type { Operation, Protocol } from "../values/vocabulary.ts";
import {
  finishReason,
  isNamedStreamFailure,
  isResponsesTerminalEvent,
} from "../protocol/finish.ts";
import { numberLiteral } from "../protocol/json.ts";
import { countHostedToolOutputs } from "../protocol/usage-tool-outputs.ts";
import type { ProviderErrorDiagnostics } from "./config.ts";
import { getAtPath, literalAtPath, type MatchedProviderError } from "./declarative.ts";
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

type ErrorObservationDiagnostics = Pick<ProviderErrorDiagnostics, "code_path" | "ok_values">;

function observedCode(fields: Record<string, unknown>, key: string) {
  return numberLiteral(fields, key) === undefined ? safeProviderIdentifier(fields[key]) : undefined;
}

function businessStatus(body: Record<string, unknown>, diagnostics?: ErrorObservationDiagnostics) {
  if (!diagnostics?.code_path) return;
  const path = assertSafeFieldPath(diagnostics.code_path);
  const value = getAtPath(body, path);
  if (value === undefined || value === null) return;
  const rounded = typeof value === "number" && literalAtPath(body, path) !== undefined;
  const allowed = diagnostics.ok_values;
  return {
    code: rounded ? undefined : safeProviderIdentifier(value),
    failed: Boolean(allowed?.length && (rounded || !allowed.includes(value as string | number))),
  };
}

export function providerTaskQueryError(
  body: Record<string, unknown>,
  taskFailurePath: string | undefined,
  diagnostics?: ErrorObservationDiagnostics,
): { code?: string } | undefined {
  if (body.type === "error" || (body.error && !taskFailurePath?.startsWith("error."))) {
    const code = observedCode(optionalObject(body.error), "code");
    return code ? { code } : {};
  }
  if (taskFailurePath !== diagnostics?.code_path) {
    const status = businessStatus(body, diagnostics);
    if (status?.failed) return status.code ? { code: status.code } : {};
  }
  return undefined;
}

export function observeProviderResponse(
  protocol: Operation,
  body: Record<string, unknown> | undefined,
  event: string | undefined,
  diagnostics?: ErrorObservationDiagnostics,
  matchedError?: MatchedProviderError,
  httpRejected = false,
): ProviderResponseObservation {
  const fields = body ?? {};
  const response = protocol === "responses" ? optionalObject(fields.response ?? fields) : fields;
  const error = optionalObject(response.error ?? fields.error);
  const eventType = safeProviderIdentifier(fields.type ?? event);
  const failureEvent = isNamedStreamFailure(eventType) || isNamedStreamFailure(event);
  const business = businessStatus(fields, diagnostics);
  const businessCode = business?.code;
  const errorContext = Boolean(
    matchedError ||
    failureEvent ||
    httpRejected ||
    response.error ||
    fields.error ||
    business?.failed ||
    statusIsFailure(response.status),
  );
  const codeField = error.code !== null && error.code !== undefined ? "code" : "status";
  const providerCode =
    safeProviderIdentifier(matchedError?.code) ??
    (error[codeField] !== null && error[codeField] !== undefined
      ? observedCode(error, codeField)
      : failureEvent || httpRejected
        ? observedCode(fields, "code")
        : undefined) ??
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
