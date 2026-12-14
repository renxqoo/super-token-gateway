import { classifyUpstreamErrorSubcode } from "../protocol/sse.ts";
import { joinBase } from "./endpoint-url.ts";
import { ModelError, isPlainObject, optionalObject } from "../values/errors.ts";
import { isNamedStreamFailure } from "../protocol/finish.ts";
import type { Protocol, Usage, UsageCachePartition } from "../values/vocabulary.ts";
import { compareExactNumber } from "../protocol/policy.ts";
import { coerceInteger } from "../values/numbers.ts";
import {
  clearExactProperty,
  copyExact,
  numberLiteral,
  setExactProperty,
  trackExactChild,
} from "../protocol/json.ts";
import { readUsageQuantity, validateUsageObject } from "../protocol/usage.ts";
import { retainInputEvidence } from "../protocol/usage-input.ts";
import type {
  BinaryResponseConfig,
  BodyTransformRule,
  DeclarativeProviderConfig,
  EndpointTemplate,
  ErrorMatchRule,
  MessagesCompatConfig,
  ProviderAdapterOverrides,
  ProviderErrorDiagnostics,
  ResponseTransformRule,
  UsageAliasRule,
} from "./config.ts";
import type { ProviderHealthScope, ProviderRetryKind } from "./resolved.ts";
import { assertSafeFieldPath, assertSafeRelativePath } from "./guards.ts";

export function getAtPath(obj: unknown, parts: readonly string[]): unknown {
  let cur: unknown = obj;
  for (const seg of parts) {
    if (cur === null || typeof cur !== "object" || Array.isArray(cur)) return undefined;
    if (!Object.hasOwn(cur, seg)) return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

export function literalAtPath(body: unknown, path: readonly string[]): string | undefined {
  const parent = getAtPath(body, path.slice(0, -1));
  return parent !== null && typeof parent === "object"
    ? numberLiteral(parent, path.at(-1)!)
    : undefined;
}

export function matchesField(body: unknown, path: readonly string[], expected: unknown): boolean {
  if (getAtPath(body, path) !== expected) return false;
  if (typeof expected !== "number") return true;
  const literal = literalAtPath(body, path);
  return literal === undefined || compareExactNumber(literal, expected) === 0;
}

export function setAtPath(
  root: Record<string, unknown>,
  parts: readonly string[],
  value: unknown,
  literal?: string,
): void {
  const ancestors: Record<string, unknown>[] = [];
  const carryExact = literal !== undefined || (value !== null && typeof value === "object");
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (carryExact) ancestors.push(cur);
    const existing = Object.hasOwn(cur, seg) ? cur[seg] : undefined;
    if (existing !== null && typeof existing === "object" && !Array.isArray(existing)) {
      const cloned = copyExact(existing, { ...(existing as Record<string, unknown>) });
      cur[seg] = cloned;
      cur = cloned;
    } else {
      const created: Record<string, unknown> = {};
      cur[seg] = created;
      cur = created;
    }
  }
  const key = parts[parts.length - 1]!;
  clearExactProperty(cur, key);
  cur[key] = value;
  if (literal !== undefined) setExactProperty(cur, key, literal);
  if (value !== null && typeof value === "object") trackExactChild(cur, value);
  for (const parent of ancestors.reverse()) {
    trackExactChild(parent, cur);
    cur = parent;
  }
}

export function deleteAtPath(root: Record<string, unknown>, parts: readonly string[]): void {
  let cur: Record<string, unknown> = root;
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i]!;
    if (!Object.hasOwn(cur, seg)) return;
    const next = cur[seg];
    if (next === null || typeof next !== "object" || Array.isArray(next)) return;
    const cloned = copyExact(next, { ...(next as Record<string, unknown>) });
    cur[seg] = cloned;
    cur = cloned;
  }
  const key = parts[parts.length - 1]!;
  clearExactProperty(cur, key);
  delete cur[key];
}

function isUnset(value: unknown): boolean {
  return value === undefined || value === null;
}

function isStrictPathPrefix(prefix: readonly string[], target: readonly string[]): boolean {
  if (prefix.length >= target.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (prefix[i] !== target[i]) return false;
  }
  return true;
}

function moveAtPath(
  root: Record<string, unknown>,
  from: string,
  to: string,
  overwrite?: boolean,
): void {
  const fromParts = assertSafeFieldPath(from);
  const toParts = assertSafeFieldPath(to);
  if (from === to) return;
  const value = getAtPath(root, fromParts);
  if (value === undefined) return;
  const willWrite = overwrite || isUnset(getAtPath(root, toParts));
  if (willWrite) {
    const literal = typeof value === "number" ? literalAtPath(root, fromParts) : undefined;
    deleteAtPath(root, fromParts);
    setAtPath(root, toParts, value, literal);
    return;
  }
  if (!isStrictPathPrefix(fromParts, toParts)) {
    deleteAtPath(root, fromParts);
  }
}

type MediaStreamTerminal =
  { event: string } | { parts: string[]; equals: string | number | boolean };

export function matchesMediaStreamTerminal(
  terminal: MediaStreamTerminal | undefined,
  event: string,
  body?: unknown,
): boolean {
  if (!terminal) return false;
  return "event" in terminal
    ? terminal.event === event
    : matchesField(body, terminal.parts, terminal.equals);
}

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

export function mergeAdapterOverrides(
  base: DeclarativeProviderConfig,
  channelConfig?: ProviderAdapterOverrides,
  routeOverrides?: ProviderAdapterOverrides,
  declarative = true,
): {
  extra_headers: Record<string, string>;
  query_params: Record<string, string>;
  path_override?: ProviderAdapterOverrides["path_override"];
  upstream_protocol?: Protocol;
  request_transforms: BodyTransformRule[];
  pricing_attribute_paths?: Record<string, string[]>;
  response_transforms: ResponseTransformRule[];
  error_rules: ErrorMatchRule[];
  error_diagnostics?: ProviderErrorDiagnostics;
  usage_aliases: UsageAliasRule[];
  usage_cache_partition?: UsageCachePartition;
  media_stream_terminal?: MediaStreamTerminal;
  media_stream_image?: { event: string; parts?: string[] };
  backfill_missing_reasoning_on_tool_turns?: boolean;
  strip_custom_tool_type?: boolean;
  messages_compat?: MessagesCompatConfig;
  binary_response?: BinaryResponseConfig;
} {
  const extra_headers: Record<string, string> = {
    ...base.extra_headers,
    ...channelConfig?.extra_headers,
    ...routeOverrides?.extra_headers,
  };
  const query_params: Record<string, string> = {
    ...channelConfig?.query_params,
    ...routeOverrides?.query_params,
  };
  const path_override = routeOverrides?.path_override ?? channelConfig?.path_override;
  const configuredProtocol =
    routeOverrides?.upstream_protocol ??
    (routeOverrides?.path_override === undefined ? channelConfig?.upstream_protocol : undefined);
  const upstreamProtocol =
    typeof configuredProtocol === "string"
      ? configuredProtocol
      : declarative && configuredProtocol?.declarative_base_dialects.includes(base.base_dialect)
        ? configuredProtocol.protocol
        : undefined;
  const request_transforms: BodyTransformRule[] = [
    ...(base.request_transforms ?? []),
    ...(channelConfig?.request_transforms ?? []),
    ...(routeOverrides?.request_transforms ?? []),
  ];
  const response_transforms: ResponseTransformRule[] = [
    ...(base.response_transforms ?? []),
    ...(channelConfig?.response_transforms ?? []),
    ...(routeOverrides?.response_transforms ?? []),
  ];
  const error_rules: ErrorMatchRule[] = [
    ...(base.error_rules ?? []),
    ...(channelConfig?.error_rules ?? []),
    ...(routeOverrides?.error_rules ?? []),
  ];
  const errorDiagnostics = mergeErrorDiagnostics(
    mergeErrorDiagnostics(base.error_diagnostics, channelConfig?.error_diagnostics),
    routeOverrides?.error_diagnostics,
  );
  const usage_aliases: UsageAliasRule[] = [
    ...(base.usage_aliases ?? []),
    ...(channelConfig?.usage_aliases ?? []),
    ...(routeOverrides?.usage_aliases ?? []),
  ];
  const cachePartition =
    base.usage_dialect === "openai"
      ? (routeOverrides?.usage_cache_partition ??
        channelConfig?.usage_cache_partition ??
        base.usage_cache_partition)
      : undefined;
  const mediaTerminal =
    routeOverrides?.media_stream_terminal ??
    channelConfig?.media_stream_terminal ??
    base.media_stream_terminal;
  const mediaImage =
    routeOverrides?.media_stream_image ??
    channelConfig?.media_stream_image ??
    base.media_stream_image;
  const backfillMissingReasoning =
    routeOverrides?.backfill_missing_reasoning_on_tool_turns ??
    channelConfig?.backfill_missing_reasoning_on_tool_turns ??
    base.backfill_missing_reasoning_on_tool_turns;
  const stripCustomTool =
    routeOverrides?.strip_custom_tool_type ??
    channelConfig?.strip_custom_tool_type ??
    base.strip_custom_tool_type;
  const messagesCompat =
    routeOverrides?.messages_compat ?? channelConfig?.messages_compat ?? base.messages_compat;
  const binaryResponse =
    routeOverrides?.binary_response ?? channelConfig?.binary_response ?? base.binary_response;
  const mergedPricingPaths: Record<string, string> = {};
  for (const source of [
    base.pricing_attribute_paths,
    channelConfig?.pricing_attribute_paths,
    routeOverrides?.pricing_attribute_paths,
  ]) {
    if (!source) continue;
    for (const [attribute, path] of Object.entries(source)) {
      if (path !== undefined) mergedPricingPaths[attribute] = path;
    }
  }
  const pricingPaths = Object.entries(mergedPricingPaths);
  return {
    extra_headers,
    query_params,
    ...(path_override ? { path_override } : {}),
    ...(upstreamProtocol ? { upstream_protocol: upstreamProtocol } : {}),
    request_transforms,
    ...(pricingPaths.length && {
      pricing_attribute_paths: Object.fromEntries(
        pricingPaths.map(([attribute, path]) => [attribute, assertSafeFieldPath(path)]),
      ),
    }),
    response_transforms,
    error_rules,
    ...(errorDiagnostics ? { error_diagnostics: errorDiagnostics } : {}),
    usage_aliases,
    ...(cachePartition ? { usage_cache_partition: cachePartition } : {}),
    ...(mediaTerminal
      ? {
          media_stream_terminal:
            "event" in mediaTerminal
              ? mediaTerminal
              : { parts: assertSafeFieldPath(mediaTerminal.path), equals: mediaTerminal.equals },
        }
      : {}),
    ...(mediaImage
      ? {
          media_stream_image: {
            event: mediaImage.event,
            ...(mediaImage.data_path ? { parts: assertSafeFieldPath(mediaImage.data_path) } : {}),
          },
        }
      : {}),
    ...(backfillMissingReasoning ? { backfill_missing_reasoning_on_tool_turns: true } : {}),
    ...(stripCustomTool ? { strip_custom_tool_type: true } : {}),
    ...(messagesCompat ? { messages_compat: messagesCompat } : {}),
    ...(binaryResponse ? { binary_response: binaryResponse } : {}),
  };
}

export function applyBodyTransforms(
  body: Record<string, unknown>,
  rules: readonly BodyTransformRule[],
): Record<string, unknown> {
  if (rules.length === 0) return body;
  const out = copyExact(body, { ...body });
  for (const rule of rules) {
    switch (rule.op) {
      case "rename":
      case "move_to": {
        moveAtPath(out, rule.from, rule.to, rule.overwrite);
        break;
      }
      case "drop": {
        deleteAtPath(out, assertSafeFieldPath(rule.path));
        break;
      }
      case "set_default": {
        const parts = assertSafeFieldPath(rule.path);
        if (isUnset(getAtPath(out, parts))) {
          setAtPath(out, parts, structuredClone(rule.value));
        }
        break;
      }
      case "force_set": {
        const parts = assertSafeFieldPath(rule.path);
        setAtPath(out, parts, structuredClone(rule.value));
        break;
      }
      case "clamp": {
        const parts = assertSafeFieldPath(rule.path);
        const targetParts = rule.to ? assertSafeFieldPath(rule.to) : parts;
        if (
          rule.overwrite === false &&
          rule.to !== undefined &&
          rule.to !== rule.path &&
          !isUnset(getAtPath(out, targetParts))
        ) {
          break;
        }
        const cur = getAtPath(out, parts);
        if (typeof cur === "number" && Number.isFinite(cur)) {
          const literal = literalAtPath(out, parts);
          if (literal !== undefined) {
            if (rule.min !== undefined && compareExactNumber(literal, rule.min) < 0) {
              setAtPath(out, targetParts, rule.min);
            } else if (rule.max !== undefined && compareExactNumber(literal, rule.max) > 0) {
              setAtPath(out, targetParts, rule.max);
            } else if (rule.to) {
              setAtPath(out, targetParts, cur, literal);
            }
          } else {
            let next = cur;
            if (rule.min !== undefined && next < rule.min) next = rule.min;
            if (rule.max !== undefined && next > rule.max) next = rule.max;
            if (rule.to || next !== cur) setAtPath(out, targetParts, next);
          }
        } else if (rule.default !== undefined) {
          let fallback = rule.default;
          if (rule.min !== undefined && fallback < rule.min) fallback = rule.min;
          if (rule.max !== undefined && fallback > rule.max) fallback = rule.max;
          setAtPath(out, targetParts, fallback);
        }
        break;
      }
      case "delete_if_equals": {
        const parts = assertSafeFieldPath(rule.path);
        if (matchesField(out, parts, rule.value)) {
          deleteAtPath(out, parts);
        }
        break;
      }
      case "map_value": {
        const fromParts = assertSafeFieldPath(rule.from);
        const toParts = assertSafeFieldPath(rule.to);
        if (rule.overwrite === false && !isUnset(getAtPath(out, toParts))) break;
        const raw = getAtPath(out, fromParts);
        if (typeof raw === "string") {
          const trimmed = raw.trim();
          const key = rule.case_insensitive ? trimmed.toLowerCase() : trimmed;
          let mapped: string | number | boolean | undefined;
          if (Object.hasOwn(rule.map, key)) {
            mapped = rule.map[key];
          } else if (rule.case_insensitive) {
            for (const [entryKey, entryValue] of Object.entries(rule.map)) {
              if (entryKey.toLowerCase() === key) {
                mapped = entryValue;
                break;
              }
            }
          }
          if (mapped !== undefined) {
            setAtPath(out, toParts, mapped);
          } else if (rule.fallback === "source") {
            const next = trimmed || rule.default;
            if (next !== undefined) setAtPath(out, toParts, next);
          } else if (rule.fallback === "default" && rule.default !== undefined) {
            setAtPath(out, toParts, rule.default);
          }
        } else if (
          (rule.fallback === "default" || rule.fallback === "source") &&
          rule.default !== undefined
        ) {
          setAtPath(out, toParts, rule.default);
        }
        break;
      }
      case "coerce_integer": {
        const fromParts = assertSafeFieldPath(rule.from);
        const toParts = assertSafeFieldPath(rule.to);
        if (rule.overwrite === false && !isUnset(getAtPath(out, toParts))) break;
        const raw = getAtPath(out, fromParts);
        const literal = typeof raw === "number" ? literalAtPath(out, fromParts) : undefined;
        const value = coerceInteger(raw, literal, rule.round !== false);
        if (value === undefined) break;
        if (rule.min !== undefined && value < rule.min) break;
        if (rule.max !== undefined && value > rule.max) break;
        setAtPath(out, toParts, value);
        break;
      }
      case "build_array": {
        const toParts = assertSafeFieldPath(rule.to);
        if (rule.overwrite === false && !isUnset(getAtPath(out, toParts))) break;
        const built: Record<string, unknown>[] = [];
        let valid = true;
        for (const item of rule.items) {
          const raw = getAtPath(out, assertSafeFieldPath(item.from));
          const str = typeof raw === "string" ? (item.trim ? raw.trim() : raw) : "";
          if (typeof raw !== "string" || (item.trim && str.length === 0)) {
            if (item.optional) continue;
            valid = false;
            break;
          }
          const entry = structuredClone(item.template);
          setAtPath(entry, assertSafeFieldPath(item.value_path), str);
          built.push(entry);
        }
        if (valid && built.length > 0) setAtPath(out, toParts, built);
        break;
      }
    }
  }
  return out;
}

export function applyResponseTransforms(
  body: Record<string, unknown>,
  rules: readonly ResponseTransformRule[],
): Record<string, unknown> {
  if (rules.length === 0) return body;
  const out = copyExact(body, { ...body });
  for (const rule of rules) {
    if (rule.op === "rename") {
      moveAtPath(out, rule.from, rule.to, rule.overwrite);
    } else if (rule.op === "drop") {
      deleteAtPath(out, assertSafeFieldPath(rule.path));
    } else if (rule.op === "set_default") {
      const parts = assertSafeFieldPath(rule.path);
      if (getAtPath(out, parts) === undefined) {
        setAtPath(out, parts, structuredClone(rule.value));
      }
    }
  }
  return out;
}

export function selectEndpointPath(
  path: ProviderAdapterOverrides["path_override"],
  isStream: boolean,
): string | undefined {
  return typeof path === "string"
    ? path
    : ((isStream ? path?.stream_path : undefined) ?? path?.path);
}

export function resolveEndpointPath(
  template: EndpointTemplate | undefined,
  options: {
    config?: Pick<DeclarativeProviderConfig, "base_dialect">;
    operation: string;
    upstreamModel: string;
    isStream: boolean;
    pathOverride?: ProviderAdapterOverrides["path_override"];
  },
): string | undefined {
  const { operation, upstreamModel, isStream, pathOverride } = options;
  const path = selectEndpointPath(pathOverride ?? template, isStream);
  if (!path?.includes("${")) return path;
  const model =
    options.config?.base_dialect === "gemini" &&
    /^models\/[^/]+$/.test(upstreamModel) &&
    /^[^?#]*\/models\/\$\{(?:encoded_)?model\}:/.test(path)
      ? upstreamModel.slice("models/".length)
      : upstreamModel;
  const vars: Record<string, string> = {
    model,
    encoded_model: encodeURIComponent(model),
    operation,
  };
  return path.replace(/\$\{([a-z_]+)\}/g, (_, key: string) => {
    if (!Object.hasOwn(vars, key))
      throw new Error(`Unsupported endpoint template variable: ${key}`);
    return vars[key]!;
  });
}

export function renderEndpointUrl(options: {
  baseUrl: string;
  config: DeclarativeProviderConfig;
  operation: string;
  upstreamModel: string;
  isStream: boolean;
  pathOverride?: ProviderAdapterOverrides["path_override"];
  extraQuery?: Record<string, string>;
}): URL {
  const tpl =
    options.config.endpoints[options.operation as keyof DeclarativeProviderConfig["endpoints"]] ??
    options.config.endpoints.default;
  const renderedPath = resolveEndpointPath(tpl, options);
  if (renderedPath === undefined) {
    throw new Error(`Provider missing endpoint template for operation ${options.operation}`);
  }
  assertSafeRelativePath(renderedPath);
  const url = joinBase(options.baseUrl, renderedPath);
  for (const [k, v] of Object.entries(tpl?.query ?? {})) {
    url.searchParams.set(k, v);
  }
  if (options.isStream) {
    for (const [k, v] of Object.entries(tpl?.stream_query ?? {})) {
      url.searchParams.set(k, v);
    }
  }
  for (const [k, v] of Object.entries(options.extraQuery ?? {})) {
    url.searchParams.set(k, v);
  }
  return url;
}

export type MatchedProviderError = {
  retry_kind: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  code?: string | number;
  execution?: "NOT_EXECUTED";
  rule_index?: number;
  message?: string;
  retry_after_ms?: number;
};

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

export function wasmProviderError(output: {
  retry_kind?: ProviderRetryKind;
  health_scope?: ProviderHealthScope;
  retry_after_ms?: number;
  error_message?: string;
}): MatchedProviderError | null {
  if (!output.retry_kind) return null;
  return {
    retry_kind: output.retry_kind,
    ...(output.health_scope ? { health_scope: output.health_scope } : {}),
    ...(output.error_message !== undefined ? { message: output.error_message } : {}),
    ...(output.retry_after_ms !== undefined ? { retry_after_ms: output.retry_after_ms } : {}),
  };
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
