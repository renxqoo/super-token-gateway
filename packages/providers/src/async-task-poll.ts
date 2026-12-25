import { joinBase, type DeclarativeProviderConfig } from "@gateway/ai";
import { publicInferencePaths, UpstreamPreDispatchError } from "@gateway/contracts";

export type PolledAsyncTaskStatus = "QUEUED" | "PROCESSING" | "SUCCEEDED" | "FAILED" | "CANCELLED";

export type PolledAsyncTaskFailureCategory =
  | "UPSTREAM_SYSTEM"
  | "TIMEOUT"
  | "USER_CANCELLED"
  | "CONTENT_POLICY"
  | "INVALID_INPUT"
  | "UPSTREAM_BILLED"
  | "UNKNOWN";

export type AsyncTaskPollClassification =
  | { readonly status: "QUEUED" | "PROCESSING" | "SUCCEEDED" | "CANCELLED" }
  | {
      readonly status: "FAILED";
      readonly failureCategory: PolledAsyncTaskFailureCategory;
      readonly upstreamBilled: boolean;
    };

const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const DEFAULT_SUCCEEDED = new Set(["succeeded", "completed", "success", "done"]);
const DEFAULT_FAILED = new Set(["failed", "fail", "error"]);
const DEFAULT_CANCELLED = new Set(["cancelled", "canceled"]);
const DEFAULT_QUEUED = new Set(["queued", "pending", "submitted"]);
const VALID_FAILURE_CATEGORIES = new Set<PolledAsyncTaskFailureCategory>([
  "UPSTREAM_SYSTEM",
  "TIMEOUT",
  "USER_CANCELLED",
  "CONTENT_POLICY",
  "INVALID_INPUT",
  "UPSTREAM_BILLED",
  "UNKNOWN",
]);

function readDotPath(obj: Record<string, unknown>, path: string): unknown {
  const parts = path.split(".");
  let cur: unknown = obj;
  for (const part of parts) {
    if (!part || FORBIDDEN_PATH_SEGMENTS.has(part)) return undefined;
    if (cur === null || typeof cur !== "object" || !Object.hasOwn(cur, part)) return undefined;
    cur = (cur as Record<string, unknown>)[part];
  }
  return cur;
}

function joinAsyncTaskUrl(baseUrl: string, relativePath: string): URL {
  try {
    return joinBase(baseUrl, relativePath);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Invalid upstream URL";
    throw new UpstreamPreDispatchError("unsafe_upstream", message, error);
  }
}

function selectAsyncTaskBasePath(
  config: DeclarativeProviderConfig,
  operation: "videos" | "batches",
): string {
  return operation === "batches"
    ? (config.endpoints.batches?.path ?? publicInferencePaths.batches)
    : (config.endpoints.videos?.path ?? publicInferencePaths.videos);
}

export function extractUpstreamAsyncTaskId(
  body: Record<string, unknown>,
  config?: DeclarativeProviderConfig,
): string | null {
  const customPath = config?.async_task_config?.task_id_path;
  const paths = customPath ? [customPath] : ["id", "task_id", "data.task_id", "name"];
  for (const path of paths) {
    const value = readDotPath(body, path);
    if (typeof value === "string") {
      const trimmed = value.trim();
      if (trimmed.length > 0 && trimmed.length <= 256 && trimmed !== "." && trimmed !== "..") {
        return trimmed;
      }
    }
    if (typeof value === "number" && Number.isFinite(value)) {
      return String(value);
    }
  }
  return null;
}

export function normalizeInitialAsyncTaskStatus(
  body: Record<string, unknown>,
  config?: DeclarativeProviderConfig,
): PolledAsyncTaskStatus {
  const statusPath = config?.async_task_config?.status_path ?? "status";
  const raw = readDotPath(body, statusPath);
  const normalized = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!normalized || DEFAULT_QUEUED.has(normalized)) return "QUEUED";
  if (
    config?.async_task_config?.succeeded_values?.some((v) => v.toLowerCase() === normalized) ||
    DEFAULT_SUCCEEDED.has(normalized)
  ) {
    return "SUCCEEDED";
  }
  if (DEFAULT_CANCELLED.has(normalized)) return "CANCELLED";
  if (
    config?.async_task_config?.failed_values?.some((v) => v.toLowerCase() === normalized) ||
    DEFAULT_FAILED.has(normalized)
  ) {
    return "FAILED";
  }
  return "PROCESSING";
}

export function buildAsyncTaskStatusUrl(
  baseUrl: string,
  config: DeclarativeProviderConfig,
  upstreamTaskId: string,
  operation: "videos" | "batches" = "videos",
): URL {
  const encodedId = encodeURIComponent(upstreamTaskId);
  const asyncCfg = config.async_task_config;
  if (asyncCfg?.query_path) {
    const queryParam = asyncCfg.query_param?.trim() || undefined;
    if (asyncCfg.query_path.includes("${task_id}")) {
      const url = joinAsyncTaskUrl(
        baseUrl,
        asyncCfg.query_path.replaceAll("${task_id}", encodedId),
      );
      if (queryParam) {
        url.searchParams.set(queryParam, upstreamTaskId);
      }
      return url;
    }
    if (!queryParam) {
      throw new UpstreamPreDispatchError(
        "unsafe_upstream",
        "Async task query_path must include ${task_id} or query_param",
      );
    }
    const url = joinAsyncTaskUrl(baseUrl, asyncCfg.query_path);
    url.searchParams.set(queryParam, upstreamTaskId);
    return url;
  }
  const basePath = selectAsyncTaskBasePath(config, operation);
  return joinAsyncTaskUrl(baseUrl, `${basePath.replace(/\/+$/, "")}/${encodedId}`);
}

export function buildAsyncTaskCancelUrl(
  baseUrl: string,
  config: DeclarativeProviderConfig,
  upstreamTaskId: string,
  operation: "videos" | "batches" = "videos",
): URL {
  const encodedId = encodeURIComponent(upstreamTaskId);
  const basePath = selectAsyncTaskBasePath(config, operation);
  return joinAsyncTaskUrl(baseUrl, `${basePath.replace(/\/+$/, "")}/${encodedId}/cancel`);
}

function parseBilledFlag(value: unknown): boolean {
  if (value === true) return true;
  if (typeof value === "number" && Number.isFinite(value) && value > 0) return true;
  if (typeof value === "string") {
    const text = value.trim().toLowerCase();
    if (text === "true" || text === "yes") return true;
    if (/^\d+(?:\.\d+)?$/.test(text) && /[1-9]/.test(text)) return true;
  }
  return false;
}

function extractFailureCode(
  body: Record<string, unknown>,
  config?: DeclarativeProviderConfig,
): string | null {
  const custom = config?.async_task_config?.error_code_path;
  const paths = custom
    ? [custom, "error_code", "error.code", "error.type"]
    : ["error_code", "error.code", "error.type", "code"];
  for (const path of paths) {
    const val = readDotPath(body, path);
    if (typeof val === "string" && val.trim().length > 0) return val.trim();
    if (typeof val === "number" && Number.isFinite(val)) return String(val);
  }
  return null;
}

function classifyFailureCode(code: string): PolledAsyncTaskFailureCategory {
  const lower = code.trim().toLowerCase();
  if (lower === "upstream_billed" || lower === "billed") return "UPSTREAM_BILLED";
  if (lower === "user_cancelled" || lower === "cancelled" || lower === "canceled") {
    return "USER_CANCELLED";
  }
  if (
    lower.includes("timeout") ||
    lower.includes("timed_out") ||
    lower.includes("deadline_exceeded")
  ) {
    return "TIMEOUT";
  }
  if (
    lower.includes("content_policy") ||
    lower.includes("moderation") ||
    lower.includes("safety") ||
    lower.includes("policy_violation") ||
    lower.includes("nsfw")
  ) {
    return "CONTENT_POLICY";
  }
  if (lower.includes("invalid_") || lower.includes("bad_request") || lower.includes("validation")) {
    return "INVALID_INPUT";
  }
  if (
    lower === "upstream_system" ||
    lower.includes("internal") ||
    lower.includes("server_error") ||
    lower.includes("upstream_error") ||
    lower.includes("service_unavailable") ||
    lower.includes("overloaded") ||
    lower === "500" ||
    lower === "502" ||
    lower === "503"
  ) {
    return "UPSTREAM_SYSTEM";
  }
  return "UNKNOWN";
}

export function classifyAsyncTaskPollResponse(
  body: Record<string, unknown>,
  config?: DeclarativeProviderConfig,
): AsyncTaskPollClassification | null {
  const asyncCfg = config?.async_task_config;
  const rawStatus = readDotPath(body, asyncCfg?.status_path ?? "status");
  const normalized = typeof rawStatus === "string" ? rawStatus.trim().toLowerCase() : "";
  if (!normalized) return null;

  if (
    asyncCfg?.succeeded_values?.some((v) => v.toLowerCase() === normalized) ||
    DEFAULT_SUCCEEDED.has(normalized)
  ) {
    return { status: "SUCCEEDED" };
  }
  if (DEFAULT_CANCELLED.has(normalized)) {
    return { status: "CANCELLED" };
  }
  const isFailed =
    (asyncCfg?.failed_values?.some((v) => v.toLowerCase() === normalized) ?? false) ||
    DEFAULT_FAILED.has(normalized);
  if (!isFailed) {
    return { status: DEFAULT_QUEUED.has(normalized) ? "QUEUED" : "PROCESSING" };
  }

  const billedFromPath = asyncCfg?.billed_indicator_path
    ? parseBilledFlag(readDotPath(body, asyncCfg.billed_indicator_path))
    : false;
  const billedDirect = parseBilledFlag(body.upstream_billed);
  if (billedFromPath || billedDirect) {
    return { status: "FAILED", failureCategory: "UPSTREAM_BILLED", upstreamBilled: true };
  }

  const explicitCategory =
    typeof body.failure_category === "string"
      ? (body.failure_category.trim().toUpperCase() as PolledAsyncTaskFailureCategory)
      : null;
  if (explicitCategory && VALID_FAILURE_CATEGORIES.has(explicitCategory)) {
    return {
      status: "FAILED",
      failureCategory: explicitCategory,
      upstreamBilled: explicitCategory === "UPSTREAM_BILLED",
    };
  }

  const code = extractFailureCode(body, config);
  if (code !== null) {
    if (asyncCfg?.non_refundable_error_codes?.some((v) => String(v) === code)) {
      return { status: "FAILED", failureCategory: "CONTENT_POLICY", upstreamBilled: false };
    }
    if (asyncCfg?.refundable_system_error_codes?.some((v) => String(v) === code)) {
      return { status: "FAILED", failureCategory: "UPSTREAM_SYSTEM", upstreamBilled: false };
    }
    const category = classifyFailureCode(code);
    return {
      status: "FAILED",
      failureCategory: category,
      upstreamBilled: category === "UPSTREAM_BILLED",
    };
  }

  return { status: "FAILED", failureCategory: "UNKNOWN", upstreamBilled: false };
}
