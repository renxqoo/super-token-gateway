import type { AsyncTaskProviderConfig } from "@gateway/ledger";
import { normalizedProviderNumber, numberLiteral } from "@gateway/protocol";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_SUCCEEDED = ["success", "succeeded", "completed"];
const DEFAULT_FAILED = ["fail", "failed", "error"];
const DEFAULT_TASK_ID_PATHS = ["task_id", "id", "data.task_id"];
const DEFAULT_ERROR_CODE_PATHS = ["error_code", "error.code", "base_resp.status_code"];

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
  return { parent, key, value: parent[key] };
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

function exactNumberText(parent: Record<string, unknown>, key: string, number: number): string {
  const value = String(number);
  const literal = numberLiteral(parent, key);
  if (!literal) return value;
  const exact = normalizedProviderNumber(literal);
  const parsed = normalizedProviderNumber(value);
  if (
    exact.digits === parsed.digits &&
    exact.exponent === parsed.exponent &&
    exact.negative === parsed.negative
  ) {
    return value;
  }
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
    return exactNumberText(field.parent, field.key, raw);
  }
  return null;
}

function isTruthyBilled(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number") return Number.isFinite(value) && value > 0;
  if (typeof value === "string") {
    const trimmed = value.trim().toLowerCase();
    return trimmed !== "" && trimmed !== "0" && trimmed !== "false" && trimmed !== "no";
  }
  return false;
}

function matchesTaskErrorCode(code: string, configured?: readonly (string | number)[]): boolean {
  return (
    configured?.some((value) =>
      typeof value === "string"
        ? value === code
        : Math.abs(value) <= Number.MAX_SAFE_INTEGER && String(value) === code,
    ) ?? false
  );
}

type AsyncTaskObservation =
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
  if (
    (config.succeeded_values ?? DEFAULT_SUCCEEDED).some((value) => value.toLowerCase() === status)
  ) {
    return { status: "SUCCEEDED" };
  }
  if (!(config.failed_values ?? DEFAULT_FAILED).some((value) => value.toLowerCase() === status)) {
    return { status: "PROCESSING" };
  }
  if (
    config.billed_indicator_path &&
    isTruthyBilled(extractByDotPath(body, config.billed_indicator_path))
  ) {
    return { status: "FAILED", evidence: "billed" };
  }

  const field = config.error_code_path
    ? findPathField(body, config.error_code_path)
    : findPresentField(body, DEFAULT_ERROR_CODE_PATHS);
  if (field) {
    const error = field.value;
    let code: string;
    if (typeof error === "number" && Number.isFinite(error)) {
      code = exactNumberText(field.parent, field.key, error);
    } else if (typeof error === "string" || typeof error === "boolean") {
      code = String(error);
    } else {
      return { status: "FAILED", evidence: "unknown" };
    }
    if (matchesTaskErrorCode(code, config.non_refundable_error_codes)) {
      return { status: "FAILED", evidence: "policy_or_client_error" };
    }
    if (matchesTaskErrorCode(code, config.refundable_system_error_codes)) {
      return { status: "FAILED", evidence: "system_error", code };
    }
  }
  return { status: "FAILED", evidence: "unknown" };
}
