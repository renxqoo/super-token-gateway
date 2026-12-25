import type { Protocol, UsageCachePartition } from "../values/vocabulary.ts";
import { compareExactNumber } from "../protocol/policy.ts";
import { coerceInteger } from "../values/numbers.ts";
import { copyExact } from "../protocol/json.ts";
import type {
  BinaryResponseConfig,
  BodyTransformRule,
  DeclarativeProviderConfig,
  ErrorMatchRule,
  MessagesCompatConfig,
  ProviderAdapterOverrides,
  ProviderErrorDiagnostics,
  ResponseTransformRule,
  UsageAliasRule,
} from "./config.ts";
import { assertSafeFieldPath } from "./guards.ts";
import {
  deleteAtPath,
  getAtPath,
  isUnset,
  literalAtPath,
  matchesField,
  moveAtPath,
  setAtPath,
  type MediaStreamTerminal,
} from "./declarative-paths.ts";
import { mergeErrorDiagnostics } from "./declarative-errors.ts";

export {
  deleteAtPath,
  getAtPath,
  literalAtPath,
  matchesField,
  matchesMediaStreamTerminal,
  renderEndpointUrl,
  resolveEndpointPath,
  selectEndpointPath,
  setAtPath,
} from "./declarative-paths.ts";
export {
  classifyProviderResponseError,
  describeProviderError,
  evaluateErrorRules,
  extractUsageAliases,
  mergeErrorDiagnostics,
  mergeUsageSources,
  mergeUsageWithAliases,
  providerErrorStatus,
  UpstreamStreamError,
  type MatchedProviderError,
} from "./declarative-errors.ts";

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
