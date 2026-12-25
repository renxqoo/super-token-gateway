import { BillingError } from "@gateway/billing";
import { GatewayError } from "@gateway/contracts";
import { fastUuidV7 } from "@gateway/db";
import { DomainError } from "@gateway/kernel";
import { PaymentError } from "@gateway/payments";
import type { SQL } from "bun";
import type { Context } from "hono";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { ZodError, z } from "zod";
import type { ConsoleEnv } from "./deps.ts";

export {
  assertDateBounds,
  defaultUtcDateRange,
  parsePositiveBigInt,
  roundNullable,
  sliceCursorPage,
  type CursorPageResult,
} from "./lib/query-helpers.ts";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const TS_ISO_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"';
export const TS_ISO_US_FMT = 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"';

export class DetailedGatewayError extends GatewayError {
  readonly details: Record<string, unknown>;

  constructor(status: number, code: string, message: string, details: Record<string, unknown>) {
    super(status, code, message);
    this.name = "DetailedGatewayError";
    this.details = details;
  }
}

export class RateLimitExceededError extends GatewayError {
  readonly retryAfterSec: number;

  constructor(message: string, retryAfterSec: number) {
    super(429, "rate_limit_exceeded", message);
    this.name = "RateLimitExceededError";
    this.retryAfterSec = Math.max(1, Math.ceil(retryAfterSec));
  }
}

export function tsIsoExpr(column: string, alias?: string): string {
  return `to_char(${column} AT TIME ZONE 'UTC', '${TS_ISO_FMT}') AS ${alias ?? column}`;
}

export type SqlUpdateBuilder = {
  readonly params: unknown[];
  set(column: string, value: unknown, cast?: string): SqlUpdateBuilder;
  setRaw(sqlExpr: string): SqlUpdateBuilder;
  addParam(value: unknown): string;
  isEmpty(): boolean;
  toSetClause(): string;
};

export function createSqlUpdateBuilder(): SqlUpdateBuilder {
  const clauses: string[] = [];
  const params: unknown[] = [];

  const builder: SqlUpdateBuilder = {
    params,
    set(column, value, cast = "") {
      const placeholder = builder.addParam(value);
      const suffix = cast ? (cast.startsWith("::") ? cast : `::${cast}`) : "";
      clauses.push(`${column} = ${placeholder}${suffix}`);
      return builder;
    },
    setRaw(sqlExpr) {
      clauses.push(sqlExpr);
      return builder;
    },
    addParam(value) {
      params.push(value);
      return `$${params.length}`;
    },
    isEmpty() {
      return clauses.length === 0;
    },
    toSetClause() {
      return clauses.join(", ");
    },
  };

  return builder;
}

export function extractPgCode(error: unknown): string | undefined {
  for (
    let cur: unknown = error;
    cur && typeof cur === "object";
    cur = (cur as { cause?: unknown }).cause
  ) {
    const rec = cur as Record<string, unknown>;
    const errno = rec.errno;
    if (typeof errno === "string" && /^[0-9A-Z]{5}$/.test(errno)) return errno;
    const code = rec.code;
    if (typeof code === "string" && /^[0-9A-Z]{5}$/.test(code)) return code;
  }
  return undefined;
}

export function extractPgConstraint(error: unknown): string | undefined {
  for (
    let cur: unknown = error;
    cur && typeof cur === "object";
    cur = (cur as { cause?: unknown }).cause
  ) {
    const constraint = (cur as Record<string, unknown>).constraint;
    if (typeof constraint === "string" && constraint.length > 0) return constraint;
  }
  return undefined;
}

export function toStatusCode(status: number): ContentfulStatusCode {
  if (status >= 200 && status <= 599) return status as ContentfulStatusCode;
  return 500;
}

export function errorJson(
  c: Context,
  status: number,
  code: string,
  message: string,
  details?: Record<string, unknown>,
): Response {
  return c.json(
    { error: { code, message, ...(details !== undefined ? { details } : {}) } },
    toStatusCode(status),
  );
}

const JSON_NUMBER_RE = /^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?$/;

function sanitizeValidationMessage(raw: string): string {
  if (/must match pattern\s*\/.*\//i.test(raw) || /Invalid string:\s*must match/i.test(raw)) {
    return "Invalid format";
  }
  return raw;
}

function serializeValidationIssue(issue: ZodError["issues"][number]): Record<string, unknown> {
  const rec = issue as unknown as Record<string, unknown>;
  const out: Record<string, unknown> = {
    path: issue.path.map(String),
    code: issue.code,
    message: sanitizeValidationMessage(issue.message),
  };
  if (typeof rec.minimum === "number") out.minimum = rec.minimum;
  else if (typeof rec.minimum === "bigint") out.minimum = rec.minimum.toString();
  if (typeof rec.maximum === "number") out.maximum = rec.maximum;
  else if (typeof rec.maximum === "bigint") out.maximum = rec.maximum.toString();
  if (typeof rec.inclusive === "boolean") out.inclusive = rec.inclusive;
  if (typeof rec.origin === "string") out.origin = rec.origin;
  if (typeof rec.format === "string") out.format = rec.format;
  if (typeof rec.expected === "string") out.expected = rec.expected;
  if (Array.isArray(rec.values)) out.values = rec.values;
  if (Array.isArray(rec.keys)) out.keys = rec.keys;
  if (typeof rec.exact === "boolean") out.exact = rec.exact;
  return out;
}

export function handleConsoleError(c: Context, error: unknown): Response {
  if (error instanceof RateLimitExceededError) {
    c.header("Retry-After", String(error.retryAfterSec));
    return errorJson(c, error.status, error.code, error.message, {
      retry_after_sec: error.retryAfterSec,
    });
  }
  if (error instanceof DetailedGatewayError) {
    return errorJson(c, error.status, error.code, error.message, error.details);
  }
  if (error instanceof GatewayError) {
    return errorJson(c, error.status, error.code, error.message);
  }
  if (error instanceof BillingError) {
    return errorJson(c, error.httpStatus, error.code.toLowerCase(), error.message);
  }
  if (error instanceof PaymentError) {
    return errorJson(c, error.statusCode, error.code.toLowerCase(), error.message);
  }
  if (error instanceof DomainError) {
    return errorJson(c, 400, error.code, error.message);
  }
  if (error instanceof ZodError) {
    const issues = error.issues.slice(0, 5).map(serializeValidationIssue);
    const first = issues[0];
    const firstPath = Array.isArray(first?.path) ? (first.path as string[]) : [];
    const path = firstPath.length > 0 ? `${firstPath.join(".")}: ` : "";
    const firstMsg = typeof first?.message === "string" ? first.message : "Invalid input";
    return errorJson(c, 400, "validation_error", `${path}${firstMsg}`, {
      issues,
    });
  }
  const pgCode = extractPgCode(error);
  if (pgCode === "23505") {
    return errorJson(c, 409, "conflict", "Resource already exists");
  }
  if (pgCode === "22003") {
    return errorJson(c, 400, "invalid_input", "Numeric value out of allowed range");
  }
  if (pgCode === "22P02") {
    return errorJson(c, 400, "invalid_input", "Malformed identifier or parameter");
  }
  if (pgCode === "P0409") {
    return errorJson(c, 400, "immutable_field", "Field cannot be modified after creation");
  }
  if (pgCode === "23503") {
    return errorJson(c, 400, "reference_error", "Referenced resource does not exist");
  }
  if (pgCode === "23514") {
    return errorJson(c, 400, "constraint_violation", "Input violates data constraint");
  }
  console.error(
    JSON.stringify({
      service: "console-api",
      event: "unhandled_error",
      error: error instanceof Error ? error.message : String(error),
    }),
  );
  return errorJson(c, 500, "internal_error", "Internal server error");
}

export async function readRawJsonObject(c: Context): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new GatewayError(400, "invalid_json", "Request body must be valid JSON");
  }
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new GatewayError(400, "invalid_json", "Request body must be a JSON object");
  }
  return raw as Record<string, unknown>;
}

export async function parseJsonBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  let raw: unknown;
  try {
    raw = await c.req.json();
  } catch {
    throw new GatewayError(400, "invalid_json", "Request body must be valid JSON");
  }
  return schema.parse(raw);
}

export async function parseOptionalJsonBody<T>(
  c: Context,
  schema: z.ZodType<T>,
  emptyFallback: unknown = {},
): Promise<T> {
  const text = await c.req.text();
  if (!text.trim()) {
    return schema.parse(emptyFallback);
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new GatewayError(400, "invalid_json", "Request body must be valid JSON");
  }
  return schema.parse(raw);
}

export function parseQuery<T>(c: Context, schema: z.ZodType<T>): T {
  const url = new URL(c.req.url);
  const query: Record<string, string> = {};
  for (const [key, value] of url.searchParams.entries()) {
    query[key] = value;
  }
  return schema.parse(query);
}

export function requireUuid(value: string, label: string): string {
  const trimmed = value.trim();
  if (!UUID_RE.test(trimmed)) {
    throw new GatewayError(400, "invalid_uuid", `Invalid UUID for ${label}`);
  }
  return trimmed;
}

export function getClientIp(c: Context<ConsoleEnv>): string | null {
  const peer = c.get("clientIp")?.trim();
  return peer ? peer.slice(0, 128) : null;
}

export { parseJsonField } from "@gateway/kernel";

export function parsePlatformSettingValue(raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  if (typeof raw !== "string") return raw;
  const trimmed = raw.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (trimmed === "null") return null;
  if (JSON_NUMBER_RE.test(trimmed)) {
    const parsed = Number(trimmed);
    const isIntegerLiteral =
      !trimmed.includes(".") && !trimmed.includes("e") && !trimmed.includes("E");
    if (isIntegerLiteral && !Number.isSafeInteger(parsed)) {
      return raw;
    }
    if (Number.isFinite(parsed)) {
      return parsed;
    }
    return raw;
  }
  if (
    (trimmed.startsWith("{") && trimmed.endsWith("}")) ||
    (trimmed.startsWith("[") && trimmed.endsWith("]")) ||
    (trimmed.startsWith('"') && trimmed.endsWith('"'))
  ) {
    try {
      return JSON.parse(trimmed) as unknown;
    } catch {
      return raw;
    }
  }
  return raw;
}

export function utcDateRangeToBounds(
  from: string,
  to: string,
): { readonly startIso: string; readonly endExclusiveIso: string } {
  const startIso = `${from}T00:00:00.000Z`;
  const endExclusiveIso = new Date(Date.parse(`${to}T00:00:00.000Z`) + 86_400_000).toISOString();
  return { startIso, endExclusiveIso };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

function auditValuesEqual(a: unknown, b: unknown): boolean {
  if (Object.is(a, b)) return true;
  if (a === null || b === null || a === undefined || b === undefined) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
      if (!auditValuesEqual(a[i], b[i])) return false;
    }
    return true;
  }
  if (isPlainRecord(a) && isPlainRecord(b)) {
    const keysA = Object.keys(a).sort();
    const keysB = Object.keys(b).sort();
    if (keysA.length !== keysB.length) return false;
    for (let i = 0; i < keysA.length; i++) {
      const key = keysA[i]!;
      if (key !== keysB[i] || !auditValuesEqual(a[key], b[key])) return false;
    }
    return true;
  }
  return false;
}

export function buildAuditChanges(
  entries: readonly (readonly [field: string, before: unknown, after: unknown])[],
): Record<string, { before: unknown; after: unknown }> {
  const changes: Record<string, { before: unknown; after: unknown }> = {};
  for (const [field, before, after] of entries) {
    if (!auditValuesEqual(before, after)) {
      changes[field] = { before, after };
    }
  }
  return changes;
}

export async function writeAuditLog(
  sql: SQL,
  entry: {
    actorUserId: string | null;
    organizationId?: string | null | undefined;
    action: string;
    targetType: string;
    targetId: string;
    payload?: Record<string, unknown> | undefined;
    ip?: string | null | undefined;
  },
): Promise<string> {
  const id = fastUuidV7();
  await sql`
    INSERT INTO public.admin_audit_logs (
      id, actor_user_id, organization_id, action, target_type, target_id, payload, ip
    )
    VALUES (
      ${id}::uuid,
      ${entry.actorUserId}::uuid,
      ${entry.organizationId ?? null}::uuid,
      ${entry.action},
      ${entry.targetType},
      ${entry.targetId},
      ${sql.json(entry.payload ?? {})},
      ${entry.ip ?? null}
    )
  `;
  return id;
}
