import { classifyUpstreamErrorSubcode } from "../protocol/sse.ts";
import { ModelError, isPlainObject, optionalObject } from "../values/errors.ts";
import { isNamedStreamFailure } from "../protocol/finish.ts";
import type { Usage } from "../values/vocabulary.ts";
import { readUsageQuantity, validateUsageObject } from "../protocol/usage.ts";
import { retainInputEvidence } from "../protocol/usage-input.ts";
import type { ErrorMatchRule, ProviderErrorDiagnostics, UsageAliasRule } from "./config.ts";
import type { ProviderHealthScope, ProviderRetryKind } from "./resolved.ts";
import { assertSafeFieldPath } from "./guards.ts";
import { getAtPath, literalAtPath, matchesField } from "./declarative-paths.ts";

export type MatchedProviderError = {
  retry_kind: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  code?: string | number;
  execution?: "NOT_EXECUTED";
  rule_index?: number;
  message?: string;
  retry_after_ms?: number;
};

export function mergeErrorDiagnostics(
  base: ProviderErrorDiagnostics | undefined,
  override: ProviderErrorDiagnostics | undefined,
): ProviderErrorDiagnostics | undefined {
  if (!base || !override) return override ?? base;
  const merged = { ...base, ...override };
  if (override.code_path && override.code_path !== base.code_path) {
    if (!override.ok_values) delete merged.ok_values;
    if (!override.summaries) delete merged.summaries;
  }
  return merged;
}

export function classifyProviderResponseError(
  status: number,
  body: unknown,
  event?: string,
): MatchedProviderError | null {
  if (!isPlainObject(body)) return null;
  const failed = isNamedStreamFailure(event) || isNamedStreamFailure(body.type);
  const error = body.error ?? (failed ? (optionalObject(body.response).error ?? body) : undefined);
  if (!isPlainObject(error)) return null;
  if (
    classifyUpstreamErrorSubcode(status, error === body.error ? body : { error }) ===
    "upstream_quota_depleted"
  )
    return { retry_kind: "quota_depleted" };
  const code = typeof error.code === "string" ? error.code : "";
  const kind = typeof error.type === "string" ? error.type : "";
  if (
    status < 300 &&
    [code, kind].some((value) =>
      ["invalid_api_key", "authentication_error", "expired_api_key", "permission_error"].includes(
        value,
      ),
    )
  )
    return { retry_kind: "auth_error" };
  if (
    (status < 300 || status === 400 || status === 404 || status === 422) &&
    [
      "model_not_found",
      "model_unavailable",
      "unsupported_model",
      "operation_not_supported",
    ].includes(code)
  )
    return { retry_kind: "model_unavailable" };
  return null;
}

export function providerErrorStatus(kind: ProviderRetryKind): 400 | 429 | 502 {
  return kind === "client_error" ? 400 : kind === "rate_limit" ? 429 : 502;
}

export class UpstreamStreamError extends ModelError {
  constructor(
    readonly provider: MatchedProviderError,
    fallbackMessage: string,
  ) {
    super(
      providerErrorStatus(provider.retry_kind),
      "upstream_stream_error",
      provider.message ?? fallbackMessage,
    );
    this.name = "UpstreamStreamError";
  }
}

export function describeProviderError(
  config: ProviderErrorDiagnostics | undefined,
  headerCode: unknown,
  body: unknown,
) {
  if (!config?.summaries) return undefined;
  const summaries = config.summaries;
  const lookup = (code: string) =>
    Object.hasOwn(summaries, code) ? { code, summary: summaries[code]! } : undefined;
  const fromHeader = typeof headerCode === "string" ? lookup(headerCode) : undefined;
  if (fromHeader || !config.code_path) return fromHeader;
  const path = assertSafeFieldPath(config.code_path);
  const value = getAtPath(body, path);
  if (typeof value === "string") return lookup(value);
  if (typeof value === "number" && Number.isSafeInteger(value) && !literalAtPath(body, path))
    return lookup(String(value));
  return undefined;
}

export function evaluateErrorRules(
  httpStatus: number,
  body: unknown,
  rules: readonly ErrorMatchRule[],
  ignoredPath?: string,
): MatchedProviderError | null {
  if (rules.length === 0 || body === null || typeof body !== "object") return null;
  for (const [index, rule] of rules.entries()) {
    if (rule.path === ignoredPath) continue;
    const statuses = rule.when_http_status ?? [200];
    if (!statuses.includes(httpStatus)) continue;
    const path = assertSafeFieldPath(rule.path);
    const val = getAtPath(body, path);
    if (val === undefined) continue;
    const exactMatch =
      (rule.equals !== undefined && matchesField(body, path, rule.equals)) ||
      (rule.in?.includes(val as string | number) && matchesField(body, path, val));
    let matched =
      exactMatch ||
      (rule.not_equals !== undefined && val !== null && !matchesField(body, path, rule.not_equals));
    if (!matched && rule.regex !== undefined && typeof val === "string") {
      if (rule.regex.length <= 128 && val.length <= 4096 && new RegExp(rule.regex).test(val))
        matched = true;
    }
    if (!matched) continue;
    const msgVal = rule.message_path
      ? getAtPath(body, assertSafeFieldPath(rule.message_path))
      : undefined;
    const raVal = rule.retry_after_path
      ? getAtPath(body, assertSafeFieldPath(rule.retry_after_path))
      : undefined;
    const rawMs =
      typeof raVal === "number" && Number.isFinite(raVal) && raVal >= 0
        ? Math.round(raVal * 1000)
        : typeof raVal === "string" && /^\d+(?:\.\d+)?$/.test(raVal.trim())
          ? Math.round(Number(raVal.trim()) * 1000)
          : undefined;
    const retryAfterMs = rawMs !== undefined && Number.isFinite(rawMs) ? rawMs : undefined;
    const exactEvidence =
      typeof val !== "number" ||
      (Number.isSafeInteger(val) && literalAtPath(body, path) === undefined);
    const configuredCode = exactMatch || (rule.not_equals !== undefined && typeof val === "number");
    return {
      retry_kind: rule.retry_kind,
      ...(rule.health_scope ? { health_scope: rule.health_scope } : {}),
      ...(configuredCode &&
        exactEvidence &&
        (typeof val === "string" || typeof val === "number") && { code: val }),
      ...(rule.execution === "NOT_EXECUTED" &&
      exactEvidence &&
      rule.regex === undefined &&
      rule.not_equals === undefined &&
      (rule.equals !== undefined || rule.in?.length)
        ? { execution: rule.execution }
        : {}),
      rule_index: index,
      ...(typeof msgVal === "string" && msgVal.length > 0 ? { message: msgVal } : {}),
      ...(retryAfterMs !== undefined ? { retry_after_ms: retryAfterMs } : {}),
    };
  }
  return null;
}

export function extractUsageAliases(
  body: unknown,
  rules: readonly UsageAliasRule[],
): Record<string, string> | null {
  if (rules.length === 0 || body === null || typeof body !== "object") return null;
  const out: Record<string, string> = {};
  let found = false;
  for (const rule of rules) {
    const parts = assertSafeFieldPath(rule.source_path);
    const key = parts.pop()!;
    const parent = getAtPath(body, parts);
    if (
      parent === null ||
      typeof parent !== "object" ||
      Array.isArray(parent) ||
      !Object.hasOwn(parent, key)
    )
      continue;
    const value = readUsageQuantity(parent as Record<string, unknown>, key, rule.target);
    if (value === undefined) continue;
    if (out[rule.target] !== undefined && out[rule.target] !== value) {
      throw new ModelError(
        502,
        "usage_alias_conflict",
        `Provider usage alias conflict on ${rule.target}`,
      );
    }
    out[rule.target] = value;
    found = true;
  }
  return found ? out : null;
}

export function mergeUsageWithAliases(
  baseUsage: Usage | undefined,
  rawBody: Record<string, unknown>,
  aliasRules: readonly UsageAliasRule[],
): Usage | undefined {
  if (aliasRules.length === 0) return baseUsage;
  const aliasRaw = extractUsageAliases(rawBody, aliasRules);
  if (!aliasRaw) return baseUsage;
  return mergeUsageSources(baseUsage, validateUsageObject(aliasRaw));
}

export function mergeUsageSources(baseUsage?: Usage, aliasUsage?: Usage): Usage | undefined {
  if (!aliasUsage) return baseUsage;
  if (!baseUsage) return aliasUsage;
  const merged: Record<string, string> = { ...(baseUsage as Record<string, string>) };
  for (const [k, v] of Object.entries(aliasUsage)) {
    if (v === undefined) continue;
    if (merged[k] !== undefined && merged[k] !== v) {
      throw new ModelError(502, "usage_alias_conflict", `Provider usage alias conflict on ${k}`);
    }
    merged[k] = v;
  }
  return retainInputEvidence(baseUsage, validateUsageObject(merged));
}
