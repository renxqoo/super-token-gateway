import type { AsyncTaskProviderConfig } from "./config.ts";
import { normalizedProviderNumber, numberLiteral } from "../protocol/json.ts";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_SUCCEEDED = ["success", "succeeded", "completed"];
const DEFAULT_FAILED = ["fail", "failed", "error", "cancelled", "canceled"];
const DEFAULT_TASK_ID_PATHS = ["task_id", "id", "data.task_id"];
const DEFAULT_ERROR_CODE_PATHS = ["error_code", "error.code"];

function findPathField(obj: Record<string, unknown>, path: string) {
  const parts = path.split(".");
  const key = parts.pop()!;
  if (!key || FORBIDDEN_SEGMENTS.has(key)) return undefined;
  let cur: unknown = obj;
  for (const part of parts) {
    if (!part || FORBIDDEN_SEGMENTS.has(part)) return undefined;
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, key)) return undefined;
  const parent = cur as Record<string, unknown>;
  return { path, parent, key, value: parent[key] };
}

function extractByDotPath(obj: Record<string, unknown>, path: string): unknown {
  return findPathField(obj, path)?.value;
}

function findPresentField(body: Record<string, unknown>, paths: readonly string[]) {
  for (const path of paths) {
    const field = findPathField(body, path);
    if (field && field.value !== undefined && field.value !== null) return field;
  }
  return undefined;
}

function exactNumberText(literal: string, exact = normalizedProviderNumber(literal)): string {
  if (exact.exponent >= 0 && exact.digits.length + exact.exponent < 256) {
    return `${exact.negative ? "-" : ""}${exact.digits}${"0".repeat(exact.exponent)}`;
  }
  return literal;
}

export function canRenderProviderTaskId(taskId: string, queryPath: string | undefined): boolean {
  return (
    (taskId !== "." && taskId !== "..") ||
    !queryPath?.split("?", 1)[0]?.split("/").includes("${task_id}")
  );
}

export function extractUpstreamTaskId(
  body: Record<string, unknown>,
  config: AsyncTaskProviderConfig | null,
): string | null {
  const field = config?.task_id_path
    ? findPathField(body, config.task_id_path)
    : findPresentField(body, DEFAULT_TASK_ID_PATHS);
  if (!field) return null;
  const raw = field.value;
  if (typeof raw === "string") {
    const trimmed = raw.trim();
    return trimmed.length > 0 &&
      trimmed.length <= 256 &&
      canRenderProviderTaskId(trimmed, config?.query_path)
      ? trimmed
      : null;
  }
  if (typeof raw === "number" && Number.isFinite(raw)) {
    return exactNumberText(numberLiteral(field.parent, field.key) ?? String(raw));
  }
  return null;
}

function billingEvidence(field: ReturnType<typeof findPathField>) {
  const value = field?.value;
  if (!field || value === undefined || value === null) return "not_reported";
  if (typeof value === "boolean") return value ? "billed" : "unbilled";
  if (typeof value === "number" && Number.isFinite(value)) {
    const number = normalizedProviderNumber(
      numberLiteral(field.parent, field.key) ?? String(value),
    );
    if (number.digits === "0") return "unbilled";
    return number.negative ? "unknown" : "billed";
  }
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "yes") return "billed";
    if (text === "false" || text === "no") return "unbilled";
    if (/^\d+(?:\.\d+)?$/.test(text)) return /[1-9]/.test(text) ? "billed" : "unbilled";
  }
  return "unknown";
}

function taskFailureCodeField(body: Record<string, unknown>, config: AsyncTaskProviderConfig) {
  return config.error_code_path
    ? findPathField(body, config.error_code_path)
    : findPresentField(body, DEFAULT_ERROR_CODE_PATHS);
}

export function taskFailureCodePath(
  body: Record<string, unknown>,
  config: AsyncTaskProviderConfig,
) {
  return taskFailureCodeField(body, config)?.path;
}

function matchesTaskErrorCode(
  code: string,
  exactRenderedCode: string | undefined,
  configured?: readonly (string | number)[],
): boolean {
  return (
    configured?.some((value) => {
      if (typeof value === "number" && !(Math.abs(value) <= Number.MAX_SAFE_INTEGER)) return false;
      const text = String(value);
      return text === code || text === exactRenderedCode;
    }) ?? false
  );
}

type AsyncTaskObservation =
  | { status: "UNOBSERVED" }
  | { status: "PROCESSING" }
  | { status: "SUCCEEDED" }
  | { status: "FAILED"; evidence: "billed" | "policy_or_client_error" | "unknown" }
  | { status: "FAILED"; evidence: "system_error"; code: string };

export function interpretAsyncTaskPoll(
  body: Record<string, unknown>,
  config: AsyncTaskProviderConfig,
): AsyncTaskObservation {
  const rawStatus = extractByDotPath(body, config.status_path ?? "status");
  const status = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  if (!status) return { status: "UNOBSERVED" };
  if (
    (config.succeeded_values ?? DEFAULT_SUCCEEDED).some((value) => value.toLowerCase() === status)
  ) {
    return { status: "SUCCEEDED" };
  }
  if (!(config.failed_values ?? DEFAULT_FAILED).some((value) => value.toLowerCase() === status)) {
    return { status: "PROCESSING" };
  }
  if (config.billed_indicator_path) {
    const evidence = billingEvidence(findPathField(body, config.billed_indicator_path));
    if (evidence === "billed" || evidence === "unknown") return { status: "FAILED", evidence };
  }

  const field = taskFailureCodeField(body, config);
  if (field) {
    const error = field.value;
    let code: string;
    let exactRenderedCode: string | undefined;
    if (typeof error === "number" && Number.isFinite(error)) {
      const rendered = String(error);
      const literal = numberLiteral(field.parent, field.key) ?? rendered;
      const exact = normalizedProviderNumber(literal);
      code = exactNumberText(literal, exact);
      if (code !== rendered) {
        const rounded = literal === rendered ? exact : normalizedProviderNumber(rendered);
        if (
          exact.digits === rounded.digits &&
          exact.exponent === rounded.exponent &&
          exact.negative === rounded.negative
        ) {
          exactRenderedCode = rendered;
        }
      }
    } else if (typeof error === "string" || typeof error === "boolean") {
      code = String(error);
    } else {
      return { status: "FAILED", evidence: "unknown" };
    }
    if (matchesTaskErrorCode(code, exactRenderedCode, config.non_refundable_error_codes)) {
      return { status: "FAILED", evidence: "policy_or_client_error" };
    }
    if (matchesTaskErrorCode(code, exactRenderedCode, config.refundable_system_error_codes)) {
      return { status: "FAILED", evidence: "system_error", code };
    }
  }
  return { status: "FAILED", evidence: "unknown" };
}
