import { exactInteger, hasExactLiterals } from "./json.ts";
import { seconds } from "./usage-duration.ts";
import { agree, partitionQuantity, quantity } from "./usage-quantities.ts";
import { cacheWritePartitionMatches, count } from "../values/numbers.ts";
import {
  dimensions,
  type Dimension,
  type UsageDialect,
  type UsageCachePartition,
  type Usage,
} from "../values/vocabulary.ts";
import { ModelError } from "../values/errors.ts";

const allowedUsageKeys = new Set<string>([...dimensions, "reasoning_tokens"]);
const decimalDurationKeys = new Set<string>(["audio_seconds", "video_seconds"]);

export function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

export function readUsageQuantity(
  source: Record<string, unknown>,
  key: string,
  dimension: string,
): string | undefined {
  const value = source[key];
  if (value === undefined || value === null) return undefined;
  if (!allowedUsageKeys.has(dimension)) {
    throw new ModelError(502, "invalid_upstream_usage", `Unsupported usage dimension ${dimension}`);
  }
  if (decimalDurationKeys.has(dimension)) return seconds(source, key, hasExactLiterals(source));
  const parsed =
    typeof value === "number" &&
    !hasExactLiterals(source) &&
    Number.isSafeInteger(value) &&
    value >= 0
      ? String(value)
      : (exactInteger(source, key) ?? count(value));
  if (parsed === undefined) {
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      `Invalid nonnegative integer for usage.${dimension}`,
    );
  }
  return parsed;
}

export function validateUsageObject(raw: unknown): Usage {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelError(502, "invalid_upstream_usage", "Usage payload must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const out: Usage = {};
  let hasAny = false;
  for (const key of Object.keys(obj)) {
    const parsed = readUsageQuantity(obj, key, key);
    if (parsed === undefined) continue;
    out[key as Dimension | "reasoning_tokens"] = parsed;
    hasAny = true;
  }
  if (!hasAny) {
    throw new ModelError(502, "invalid_upstream_usage", "Usage payload contains no dimensions");
  }
  if (
    out.reasoning_tokens !== undefined &&
    out.output_tokens !== undefined &&
    BigInt(out.reasoning_tokens) > BigInt(out.output_tokens)
  ) {
    throw new ModelError(502, "invalid_upstream_usage", "Reasoning usage exceeds total output");
  }
  if (
    !cacheWritePartitionMatches(
      out.cache_write_tokens,
      out.cache_write_5m_tokens,
      out.cache_write_1h_tokens,
      out.cache_write_12h_tokens,
    )
  ) {
    throw new ModelError(502, "usage_alias_conflict", "Provider cache write partitions disagree");
  }
  return out;
}

type CacheWriteFields =
  | "cache_write_tokens"
  | "cache_write_5m_tokens"
  | "cache_write_1h_tokens"
  | "cache_write_12h_tokens";

export function cacheWriteUsage(
  usage: Partial<Record<CacheWriteFields, string | undefined>> | undefined,
): Usage | undefined {
  if (!usage) return undefined;
  const {
    cache_write_tokens,
    cache_write_5m_tokens,
    cache_write_1h_tokens,
    cache_write_12h_tokens,
  } = usage;
  if (
    cache_write_tokens === undefined &&
    cache_write_5m_tokens === undefined &&
    cache_write_1h_tokens === undefined &&
    cache_write_12h_tokens === undefined
  )
    return undefined;
  return {
    ...(cache_write_tokens === undefined ? {} : { cache_write_tokens }),
    ...(cache_write_5m_tokens === undefined ? {} : { cache_write_5m_tokens }),
    ...(cache_write_1h_tokens === undefined ? {} : { cache_write_1h_tokens }),
    ...(cache_write_12h_tokens === undefined ? {} : { cache_write_12h_tokens }),
  };
}

export function clearCacheWriteUsage(usage: Usage): void {
  delete usage.cache_write_tokens;
  delete usage.cache_write_5m_tokens;
  delete usage.cache_write_1h_tokens;
  delete usage.cache_write_12h_tokens;
}

export function readAnthropicCacheWrites(
  raw: Record<string, unknown>,
  envelope?: Record<string, unknown>,
): Usage | undefined {
  const read = (path: string) =>
    agree(partitionQuantity(raw, path), envelope && partitionQuantity(envelope, path));
  const reportedWrite = read("cache_creation_input_tokens");
  const write5m = read("cache_creation.ephemeral_5m_input_tokens");
  const write1h = read("cache_creation.ephemeral_1h_input_tokens");
  const write =
    reportedWrite ??
    (write5m !== undefined && write1h !== undefined
      ? (BigInt(write5m) + BigInt(write1h)).toString()
      : undefined);
  if (
    (write !== undefined && write.length > 38) ||
    !cacheWritePartitionMatches(reportedWrite, write5m, write1h)
  )
    throw new ModelError(502, "usage_alias_conflict", "Provider cache write partitions disagree");
  return cacheWriteUsage({
    cache_write_tokens: write,
    cache_write_5m_tokens: write5m,
    cache_write_1h_tokens: write1h,
  });
}

export function openAIDetail(
  raw: Record<string, unknown>,
  envelope: Record<string, unknown> | undefined,
  field: string,
  name: string,
) {
  const details = asRecord(raw[field]);
  const outer = asRecord(envelope?.[field]);
  return agree(details && quantity(details, name), outer && quantity(outer, name));
}

export const openAIUsageInputDetails = {
  chat: "prompt_tokens_details",
  responses: "input_tokens_details",
} as const;

export const openAIIncludedCacheWritePaths = Object.values(openAIUsageInputDetails).map(
  (field) => `${field}.cache_write_tokens`,
);

export const openAILongCacheWritePaths = Object.values(openAIUsageInputDetails).map(
  (field) => `${field}.cache_write_tokens_details.ttl_12h_tokens`,
);

export function readIncludedCacheWrites(
  raw: Record<string, unknown>,
  writes: UsageCachePartition["writes"],
  previous?: Usage,
  envelope?: Record<string, unknown>,
): Usage | undefined {
  const read = (path?: string) =>
    agree(partitionQuantity(raw, path), envelope && partitionQuantity(envelope, path));
  let total: string | undefined;
  for (const path of openAIIncludedCacheWritePaths) total = agree(total, read(path));
  for (const path of writes?.total_fields ?? []) total = agree(total, read(path));
  const short = read(writes?.ttl_5m_field);
  const long = read(writes?.ttl_1h_field);
  let write12h: string | undefined;
  for (const path of openAILongCacheWritePaths) write12h = agree(write12h, read(path));
  if (total === undefined && short === undefined && long === undefined && write12h === undefined)
    return undefined;
  const keep = total === undefined || previous?.cache_write_tokens === undefined;
  const shortTotal = short ?? (keep ? previous?.cache_write_5m_tokens : undefined);
  const longTotal = long ?? (keep ? previous?.cache_write_1h_tokens : undefined);
  const split =
    shortTotal !== undefined && longTotal !== undefined
      ? (BigInt(shortTotal) + BigInt(longTotal)).toString()
      : undefined;
  return validateUsageObject({
    cache_write_tokens:
      total ??
      (short !== undefined && long !== undefined ? split : (previous?.cache_write_tokens ?? split)),
    cache_write_5m_tokens: shortTotal,
    cache_write_1h_tokens: longTotal,
    cache_write_12h_tokens: write12h ?? (keep ? previous?.cache_write_12h_tokens : undefined),
  });
}

export function mergeStreamCacheWrites(
  payload: Record<string, unknown>,
  kind: UsageDialect,
  aliases: Usage | undefined,
  previous: Usage | undefined,
  partition?: UsageCachePartition,
  envelope?: Record<string, unknown>,
): Usage | undefined {
  const raw = asRecord(payload.usage);
  const native =
    raw &&
    (kind === "anthropic"
      ? readAnthropicCacheWrites(raw, envelope)
      : kind === "openai"
        ? readIncludedCacheWrites(raw, partition?.writes, previous, envelope)
        : undefined);
  if (!native && !aliases) return undefined;
  const total = agree(native?.cache_write_tokens, aliases?.cache_write_tokens);
  const prior = total === undefined ? previous : undefined;
  const short = agree(
    agree(native?.cache_write_5m_tokens, aliases?.cache_write_5m_tokens),
    prior?.cache_write_5m_tokens,
  );
  const long = agree(
    agree(native?.cache_write_1h_tokens, aliases?.cache_write_1h_tokens),
    prior?.cache_write_1h_tokens,
  );
  return validateUsageObject({
    cache_write_tokens: total ?? prior?.cache_write_tokens,
    cache_write_5m_tokens: short,
    cache_write_1h_tokens: long,
    cache_write_12h_tokens: agree(
      agree(native?.cache_write_12h_tokens, aliases?.cache_write_12h_tokens),
      prior?.cache_write_12h_tokens,
    ),
  });
}

export function usageTotalConflict(kind: UsageDialect): ModelError {
  return new ModelError(
    502,
    "usage_alias_conflict",
    kind === "gemini"
      ? "Gemini cumulative usage disagrees with total"
      : "Provider total does not match token usage",
  );
}

export function assertCompleteCacheWriteUsage(
  usage: Usage | undefined,
  kind: UsageDialect,
  partition?: UsageCachePartition,
): void {
  if (
    kind === "openai" &&
    partition?.writes &&
    cacheWriteUsage(usage) &&
    usage?.cache_write_tokens === undefined
  )
    throw usageTotalConflict(kind);
}
