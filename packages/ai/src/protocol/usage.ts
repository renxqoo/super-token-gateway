import { countHostedToolOutputs } from "./usage-tool-outputs.ts";
import { exactInteger, hasExactLiterals } from "./json.ts";
import { seconds, measureDuration } from "./usage-duration.ts";
import { assertSingleTurnUsage, geminiOutputTokens } from "./token-usage-evidence.ts";
import { agree, partitionQuantity, quantity } from "./usage-quantities.ts";
import { cacheWritePartitionMatches, count } from "../values/numbers.ts";
import {
  dimensions,
  type Dimension,
  type Operation,
  type UsageDialect,
  type UsageCachePartition,
  type Usage,
} from "../values/vocabulary.ts";
import { ModelError } from "../values/errors.ts";
import {
  minimumMediaOutput,
  minimumOrdinaryMediaInput,
  modalityUsageConflicts,
  readModalityUsage,
  type NativeMedia,
} from "./usage-modalities.ts";
const allowedUsageKeys = new Set<string>([...dimensions, "reasoning_tokens"]);
const decimalDurationKeys = new Set<string>(["audio_seconds", "video_seconds"]);
type ProviderInputEvidence = {
  prompt: string | undefined;
  tool?: string | undefined;
  hit?: string | undefined;
  miss?: string | undefined;
  includedWrites?: string | undefined;
  nativeMedia?: NativeMedia | undefined;
  gemini?: true | undefined;
  geminiCandidates?: string | undefined;
};
const providerInputs = new WeakMap<Usage, ProviderInputEvidence>();

export function declaredCacheMiss(usage: Usage): string | undefined {
  const input = providerInputs.get(usage);
  return input?.miss === undefined
    ? undefined
    : (BigInt(input.miss) - includedPromptWrites(usage)).toString();
}
export function includedPromptWrites(usage: Usage): bigint {
  return BigInt(providerInputs.get(usage)?.includedWrites ?? "0");
}
export function hasIncludedPromptWrites(usage: Usage): boolean {
  return providerInputs.get(usage)?.includedWrites !== undefined;
}
export function observedOutputUsageFloor(usage: Usage): bigint {
  const input = providerInputs.get(usage);
  return minimumMediaOutput(usage, input?.nativeMedia, input?.gemini === true);
}
export function estimateUncachedInput(
  usage: Usage | undefined,
  uncachedPromptEstimate: bigint,
): bigint {
  const inputs = usage && providerInputs.get(usage);
  const miss = usage && declaredCacheMiss(usage);
  if (miss !== undefined) return BigInt(miss);
  const mediaFloor =
    usage && inputs?.nativeMedia
      ? minimumOrdinaryMediaInput(usage, inputs.nativeMedia, includedPromptWrites(usage))
      : 0n;
  return (
    (mediaFloor > uncachedPromptEstimate ? mediaFloor : uncachedPromptEstimate) +
    BigInt(inputs?.tool ?? "0")
  );
}
export function hasPositivePromptCache(usage: Usage | undefined): boolean {
  return [
    usage?.cached_input_tokens,
    usage?.cache_write_tokens,
    usage?.cache_write_5m_tokens,
    usage?.cache_write_1h_tokens,
  ].some((value) => value !== undefined && value !== "0");
}
export function retainInputEvidence(source: Usage, target: Usage): Usage {
  const inputs = providerInputs.get(source);
  if (inputs) providerInputs.set(target, inputs);
  return target;
}

export function withoutOutputUsage(usage: Usage): Usage {
  const { output_tokens: _output, ...observed } = usage;
  return retainInputEvidence(usage, observed);
}

export function streamUsageForSettlement(
  usage: Usage | undefined,
  finalOutputUsage: boolean,
  completed = false,
): Usage | undefined {
  if (
    !usage ||
    finalOutputUsage ||
    usage.output_tokens === undefined ||
    (!completed && usage.output_tokens !== "0")
  )
    return usage;
  return withoutOutputUsage(usage);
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
  const quantity =
    typeof value === "number" &&
    !hasExactLiterals(source) &&
    Number.isSafeInteger(value) &&
    value >= 0
      ? String(value)
      : (exactInteger(source, key) ?? count(value));
  if (quantity === undefined) {
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      `Invalid nonnegative integer for usage.${dimension}`,
    );
  }
  return quantity;
}

export function validateUsageObject(raw: unknown): Usage {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    throw new ModelError(502, "invalid_upstream_usage", "Usage payload must be an object");
  }
  const obj = raw as Record<string, unknown>;
  const out: Usage = {};
  let hasAny = false;
  for (const key of Object.keys(obj)) {
    const quantity = readUsageQuantity(obj, key, key);
    if (quantity === undefined) continue;
    out[key as Dimension | "reasoning_tokens"] = quantity;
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
    )
  ) {
    throw new ModelError(502, "usage_alias_conflict", "Provider cache write partitions disagree");
  }
  return out;
}

type CacheWriteFields = "cache_write_tokens" | "cache_write_5m_tokens" | "cache_write_1h_tokens";

export function cacheWriteUsage(
  usage: Partial<Record<CacheWriteFields, string | undefined>> | undefined,
): Usage | undefined {
  if (!usage) return undefined;
  const { cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens } = usage;
  if (
    cache_write_tokens === undefined &&
    cache_write_5m_tokens === undefined &&
    cache_write_1h_tokens === undefined
  )
    return undefined;
  return {
    ...(cache_write_tokens === undefined ? {} : { cache_write_tokens }),
    ...(cache_write_5m_tokens === undefined ? {} : { cache_write_5m_tokens }),
    ...(cache_write_1h_tokens === undefined ? {} : { cache_write_1h_tokens }),
  };
}

export function clearCacheWriteUsage(usage: Usage): void {
  delete usage.cache_write_tokens;
  delete usage.cache_write_5m_tokens;
  delete usage.cache_write_1h_tokens;
}
function readAnthropicCacheWrites(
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
  });
}

function openAIDetail(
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

function readIncludedCacheWrites(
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
  if (total === undefined && short === undefined && long === undefined) return undefined;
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
  });
}

function asRecord(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}
function searchRequests(tools: unknown) {
  const search = asRecord(asRecord(tools)?.web_search);
  return search && quantity(search, "num_requests");
}

function nestedStreamPayload(body: Record<string, unknown>, operation: Operation) {
  if (operation === "responses") return asRecord(body.response);
  if (operation === "messages") return asRecord(body.message);
}

function responseUsagePayload(body: Record<string, unknown>, response: Record<string, unknown>) {
  const usage = asRecord(response.usage) ?? asRecord(body.usage);
  if (!usage) return response;
  const outer = searchRequests(body.tool_usage);
  const inner = outer === undefined ? undefined : searchRequests(response.tool_usage);
  agree(outer, inner);
  const tools = outer !== undefined && inner === undefined ? body.tool_usage : response.tool_usage;
  if (usage === response.usage && tools === response.tool_usage) return response;
  return { ...response, usage, tool_usage: tools };
}

export function extractStreamUsage(
  body: Record<string, unknown>,
  operation: Operation,
  kind: UsageDialect,
  previous?: Usage,
  cachePartition?: UsageCachePartition,
  usePreviousTokensForTotal = true,
) {
  const nested = nestedStreamPayload(body, operation);
  if (nested) {
    const payload =
      operation === "responses" && kind === "openai" ? responseUsagePayload(body, nested) : nested;
    const envelope =
      (kind === "openai" || kind === "anthropic") && body.usage !== payload.usage
        ? asRecord(body.usage)
        : undefined;
    const usage = extractUsage(
      payload,
      kind,
      previous,
      cachePartition,
      usePreviousTokensForTotal,
      envelope,
    );
    if (usage) return { payload, usage, envelope };
  }
  return {
    payload: body,
    usage: extractUsage(body, kind, previous, cachePartition, usePreviousTokensForTotal),
  };
}
export function usageTotalConflicts(
  usage: Usage | undefined,
  total: string | undefined,
  requireCompleteEquality = true,
): boolean {
  if (!usage) return false;
  const inputs = providerInputs.get(usage);
  const writes = includedPromptWrites(usage);
  if (inputs?.includedWrites !== undefined && usage.cache_write_tokens !== inputs.includedWrites)
    return true;
  const promptForMedia =
    inputs?.prompt !== undefined
      ? BigInt(inputs.prompt)
      : usage.input_tokens === undefined
        ? undefined
        : BigInt(usage.input_tokens) + BigInt(usage.cached_input_tokens ?? "0") + writes;
  if (modalityUsageConflicts(usage, inputs?.nativeMedia, promptForMedia, inputs?.gemini === true))
    return true;
  if (inputs?.prompt !== undefined && usage.cached_input_tokens !== undefined) {
    const prompt = BigInt(inputs.prompt);
    const cached = BigInt(usage.cached_input_tokens);
    if (
      cached + writes > prompt ||
      (usage.input_tokens !== undefined &&
        BigInt(usage.input_tokens) + cached + writes !== prompt + BigInt(inputs.tool ?? "0"))
    )
      return true;
  }
  const floor = estimateUncachedInput(usage, 0n);
  const miss = declaredCacheMiss(usage);
  if (
    usage.input_tokens !== undefined &&
    (BigInt(usage.input_tokens) < floor || (miss !== undefined && usage.input_tokens !== miss))
  )
    return true;
  if (total === undefined) return false;
  const output = usage.output_tokens;
  const sum =
    (usage.input_tokens === undefined ? floor : BigInt(usage.input_tokens)) +
    BigInt(usage.cached_input_tokens ?? "0") +
    writes +
    (output === undefined ? observedOutputUsageFloor(usage) : BigInt(output));
  const reported = BigInt(total);
  return (
    sum > reported ||
    (requireCompleteEquality &&
      usage.input_tokens !== undefined &&
      output !== undefined &&
      sum !== reported)
  );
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
export function providerUsageTotal(body: unknown, kind: UsageDialect): string | undefined {
  if (kind !== "openai" && kind !== "gemini") return undefined;
  const value = asRecord(body);
  const raw = asRecord(kind === "gemini" ? value?.usageMetadata : value?.usage);
  if (!raw) return undefined;
  return quantity(
    raw,
    kind === "gemini" ? "totalTokenCount" : "total_tokens",
    hasExactLiterals(raw),
  );
}
export function openAIStreamUsageTotal(
  body: Record<string, unknown>,
  operation: Operation,
): string | undefined {
  return agree(
    providerUsageTotal(body, "openai"),
    providerUsageTotal(nestedStreamPayload(body, operation), "openai"),
  );
}
export function extractFinalUsage(
  body: unknown,
  kind: UsageDialect,
  cachePartition?: UsageCachePartition,
  complete = true,
): Usage | undefined {
  const total = providerUsageTotal(body, kind);
  const reported = extractUsage(body, kind, undefined, cachePartition);
  const usage = complete ? completeFinalTokenUsage(reported, total, kind) : reported;
  assertCompleteCacheWriteUsage(usage, kind, cachePartition);
  if (usageTotalConflicts(usage, total)) throw usageTotalConflict(kind);
  return usage;
}
export function completeFinalTokenUsage(
  usage: Usage | undefined,
  total: string | undefined,
  kind: UsageDialect,
): Usage | undefined {
  if (!usage || total === undefined) return usage;
  const missing =
    kind === "openai" && usage.input_tokens === undefined ? "input_tokens" : "output_tokens";
  const known = missing === "input_tokens" ? usage.output_tokens : usage.input_tokens;
  if (usage[missing] !== undefined || known === undefined) return usage;
  const derived =
    BigInt(total) -
    BigInt(known) -
    BigInt(usage.cached_input_tokens ?? "0") -
    includedPromptWrites(usage);
  const floor =
    missing === "input_tokens" ? estimateUncachedInput(usage, 0n) : observedOutputUsageFloor(usage);
  return derived < floor
    ? usage
    : retainInputEvidence(usage, { ...usage, [missing]: derived.toString() });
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
export function extractUsage(
  body: unknown,
  kind: UsageDialect,
  previous?: Usage,
  cachePartition?: UsageCachePartition,
  usePreviousTokensForTotal = true,
  envelope?: Record<string, unknown>,
): Usage | undefined {
  if (kind === "custom") return undefined;
  const value = asRecord(body);
  if (!value) return undefined;
  const raw = asRecord(kind === "gemini" ? value.usageMetadata : value.usage);
  if (!raw) return undefined;
  assertSingleTurnUsage(kind, raw);
  if (envelope) assertSingleTurnUsage(kind, envelope);
  const priorEvidence = previous && providerInputs.get(previous);
  const rawExact = hasExactLiterals(raw);
  const read = (key: string) =>
    agree(quantity(raw, key, rawExact), envelope && quantity(envelope, key));
  const prompt =
    kind === "gemini"
      ? quantity(raw, "promptTokenCount", rawExact)
      : agree(read("input_tokens"), kind === "openai" ? read("prompt_tokens") : undefined);
  const toolUse =
    kind === "gemini" ? quantity(raw, "toolUsePromptTokenCount", rawExact) : undefined;
  const previousGeminiInput = kind === "gemini" ? priorEvidence : undefined;
  const geminiPrompt = prompt ?? previousGeminiInput?.prompt;
  const geminiTool = toolUse ?? previousGeminiInput?.tool;
  const input =
    kind === "gemini" && geminiPrompt !== undefined && geminiTool !== undefined
      ? (BigInt(geminiPrompt) + BigInt(geminiTool)).toString()
      : geminiPrompt;
  const output =
    kind === "gemini"
      ? quantity(raw, "candidatesTokenCount", rawExact)
      : agree(read("output_tokens"), kind === "openai" ? read("completion_tokens") : undefined);
  const openAITotal = kind === "openai" ? read("total_tokens") : undefined;
  const totalTokens = kind === "gemini" ? quantity(raw, "totalTokenCount", rawExact) : undefined;
  const observedCached =
    kind === "openai"
      ? agree(
          agree(
            openAIDetail(raw, envelope, "prompt_tokens_details", "cached_tokens"),
            openAIDetail(raw, envelope, "input_tokens_details", "cached_tokens"),
          ),
          agree(
            partitionQuantity(raw, cachePartition?.hit_field),
            envelope && partitionQuantity(envelope, cachePartition?.hit_field),
          ),
        )
      : kind === "gemini"
        ? quantity(raw, "cachedContentTokenCount", rawExact)
        : read("cache_read_input_tokens");
  const cacheMiss =
    kind === "openai"
      ? agree(
          partitionQuantity(raw, cachePartition?.miss_field),
          envelope && partitionQuantity(envelope, cachePartition?.miss_field),
        )
      : undefined;
  const priorPartition = kind === "openai" ? priorEvidence : undefined;
  const cacheWrites =
    kind === "anthropic"
      ? readAnthropicCacheWrites(raw, envelope)
      : kind === "openai"
        ? readIncludedCacheWrites(raw, cachePartition?.writes, previous, envelope)
        : undefined;
  const includedWrites =
    kind === "openai"
      ? (cacheWrites?.cache_write_tokens ?? priorPartition?.includedWrites)
      : undefined;
  const observedReasoning =
    kind === "gemini"
      ? quantity(raw, "thoughtsTokenCount", rawExact)
      : kind === "openai"
        ? agree(
            openAIDetail(raw, envelope, "completion_tokens_details", "reasoning_tokens"),
            openAIDetail(raw, envelope, "output_tokens_details", "reasoning_tokens"),
          )
        : undefined;
  const usage: Usage = previous ? { ...previous } : {};
  const audioDuration = measureDuration(
    usage,
    raw,
    "audio_seconds",
    "audio_ms",
    kind === "openai",
    envelope,
  );
  const videoDuration = measureDuration(usage, raw, "video_seconds", "video_ms", false, envelope);
  const serverToolRequests = (key: string) =>
    kind === "anthropic"
      ? agree(partitionQuantity(raw, key), envelope && partitionQuantity(envelope, key))
      : undefined;
  const {
    webSearch: outputWebSearch,
    interpreterSessions: outputCodeInterpreter,
    fileSearch: outputFileSearch,
  } = countHostedToolOutputs(kind === "openai" ? value.output : undefined);
  const billableWebSearch = kind === "openai" ? searchRequests(value.tool_usage) : undefined;
  const webSearchRaw = read("web_search_calls");
  const webSearchAnthropic = serverToolRequests("server_tool_use.web_search_requests");
  if (
    (webSearchRaw !== undefined &&
      webSearchAnthropic !== undefined &&
      webSearchRaw !== webSearchAnthropic) ||
    (webSearchRaw !== undefined &&
      billableWebSearch !== undefined &&
      webSearchRaw !== billableWebSearch) ||
    (billableWebSearch === undefined &&
      webSearchRaw !== undefined &&
      outputWebSearch !== undefined &&
      webSearchRaw !== outputWebSearch) ||
    (webSearchAnthropic !== undefined &&
      outputWebSearch !== undefined &&
      webSearchAnthropic !== outputWebSearch)
  ) {
    throw new ModelError(502, "usage_alias_conflict", "Provider web search usage aliases disagree");
  }
  const webSearchCalls = billableWebSearch ?? webSearchRaw ?? webSearchAnthropic ?? outputWebSearch;
  const codeInterpreterRaw = read("code_interpreter_sessions");
  const codeExecutionAnthropic = serverToolRequests("server_tool_use.code_execution_requests");
  if (
    codeInterpreterRaw !== undefined &&
    codeExecutionAnthropic !== undefined &&
    codeInterpreterRaw !== codeExecutionAnthropic
  )
    throw new ModelError(
      502,
      "usage_alias_conflict",
      "Provider code execution usage aliases disagree",
    );
  const codeInterpreterSessions =
    codeInterpreterRaw ?? codeExecutionAnthropic ?? outputCodeInterpreter;
  const fileSearchRaw = read("file_search_calls");
  if (
    fileSearchRaw !== undefined &&
    outputFileSearch !== undefined &&
    fileSearchRaw !== outputFileSearch
  ) {
    throw new ModelError(
      502,
      "usage_alias_conflict",
      "Provider file search usage aliases disagree",
    );
  }
  const fileSearchCalls = fileSearchRaw ?? outputFileSearch;
  const searchUnits = read("search_units");
  const pages = read("pages");
  const media = readModalityUsage(raw, kind, prompt, output, priorEvidence?.nativeMedia, envelope);
  const hasExtendedUsage =
    webSearchCalls !== undefined ||
    codeInterpreterSessions !== undefined ||
    fileSearchCalls !== undefined ||
    searchUnits !== undefined ||
    pages !== undefined ||
    media.geminiBreakdown ||
    Object.keys(media.usage).length > 0;
  const totalInput =
    input ??
    (previous?.input_tokens !== undefined && kind !== "anthropic"
      ? (priorPartition?.prompt ??
        (BigInt(previous.input_tokens) + BigInt(previous.cached_input_tokens ?? "0")).toString())
      : undefined);
  const observedMiss = cacheMiss ?? priorPartition?.miss;
  if (
    observedMiss !== undefined &&
    includedWrites !== undefined &&
    BigInt(observedMiss) < BigInt(includedWrites)
  )
    throw usageTotalConflict(kind);
  const partitionHit =
    observedCached ?? (priorPartition ? priorPartition.hit : previous?.cached_input_tokens);
  const partitionSum =
    observedMiss !== undefined && partitionHit !== undefined
      ? (BigInt(observedMiss) + BigInt(partitionHit)).toString()
      : undefined;
  const openAIInput = input ?? partitionSum ?? (usePreviousTokensForTotal ? totalInput : undefined);
  const openAIOutput = output ?? (usePreviousTokensForTotal ? previous?.output_tokens : undefined);
  if (
    openAITotal !== undefined &&
    openAIInput !== undefined &&
    openAIOutput !== undefined &&
    BigInt(openAIInput) + BigInt(openAIOutput) !== BigInt(openAITotal)
  )
    throw usageTotalConflict(kind);
  if (
    input === undefined &&
    toolUse === undefined &&
    output === undefined &&
    !audioDuration &&
    !videoDuration &&
    !hasExtendedUsage &&
    observedCached === undefined &&
    cacheMiss === undefined &&
    cacheWrites === undefined &&
    observedReasoning === undefined
  )
    return undefined;
  let cached = observedCached ?? previous?.cached_input_tokens;
  if (
    kind === "gemini" &&
    geminiPrompt !== undefined &&
    cached !== undefined &&
    BigInt(cached) > BigInt(geminiPrompt)
  )
    throw new ModelError(
      502,
      "invalid_upstream_usage",
      "Provider cached usage exceeds Gemini prompt input",
    );
  const reasoning = observedReasoning ?? previous?.reasoning_tokens;
  const partitionPrompt =
    prompt ?? (previous?.input_tokens !== undefined ? priorPartition?.prompt : undefined);
  if (observedMiss !== undefined && partitionPrompt !== undefined) {
    const difference = BigInt(partitionPrompt) - BigInt(observedMiss);
    if (difference < 0n || (partitionHit !== undefined && difference !== BigInt(partitionHit)))
      throw new ModelError(
        502,
        "usage_alias_conflict",
        "Provider cache partition does not equal prompt usage",
      );
    cached = difference.toString();
  }
  const derivedZeroOutput =
    kind === "gemini" &&
    output === undefined &&
    totalTokens !== undefined &&
    input !== undefined &&
    BigInt(totalTokens) === BigInt(input) + BigInt(reasoning ?? "0");
  const candidateOutput =
    output ?? (derivedZeroOutput ? "0" : previousGeminiInput?.geminiCandidates);
  if (observedMiss !== undefined && cached !== undefined) {
    usage.input_tokens = observedMiss;
  } else if (totalInput !== undefined) {
    if (kind === "anthropic" || cached === undefined || cached === "0") {
      usage.input_tokens = totalInput;
    } else {
      const uncached = BigInt(totalInput) - BigInt(cached);
      if (uncached < 0n)
        throw new ModelError(
          502,
          "invalid_upstream_usage",
          "Provider cached usage exceeds total input",
        );
      usage.input_tokens = uncached.toString();
    }
  }
  if (includedWrites !== undefined && usage.input_tokens !== undefined) {
    const remaining = BigInt(usage.input_tokens) - BigInt(includedWrites);
    if (remaining < 0n) throw usageTotalConflict(kind);
    usage.input_tokens = remaining.toString();
  }
  if (candidateOutput !== undefined) {
    usage.output_tokens =
      kind === "gemini"
        ? geminiOutputTokens(candidateOutput, reasoning, input, totalTokens)
        : candidateOutput;
  }
  if (
    kind !== "gemini" &&
    reasoning !== undefined &&
    usage.output_tokens !== undefined &&
    BigInt(reasoning) > BigInt(usage.output_tokens)
  )
    throw new ModelError(502, "invalid_upstream_usage", "Reasoning usage exceeds total output");
  if (cached !== undefined) usage.cached_input_tokens = cached;
  if (cacheWrites) {
    clearCacheWriteUsage(usage);
    Object.assign(usage, cacheWrites);
  }
  if (reasoning !== undefined) usage.reasoning_tokens = reasoning;
  if (webSearchCalls !== undefined) usage.web_search_calls = webSearchCalls;
  if (codeInterpreterSessions !== undefined) {
    usage.code_interpreter_sessions = codeInterpreterSessions;
  }
  if (fileSearchCalls !== undefined) usage.file_search_calls = fileSearchCalls;
  if (searchUnits !== undefined) usage.search_units = searchUnits;
  if (pages !== undefined) usage.pages = pages;
  Object.assign(usage, media.usage);
  if (kind === "gemini") {
    providerInputs.set(usage, {
      prompt: geminiPrompt,
      tool: geminiTool,
      nativeMedia: media.native,
      gemini: true,
      geminiCandidates: candidateOutput,
    });
  } else if (kind === "openai") {
    providerInputs.set(usage, {
      prompt: partitionPrompt,
      miss: observedMiss,
      hit: partitionHit,
      includedWrites,
      nativeMedia: media.native,
    });
  }
  if (media.native && usageTotalConflicts(usage, undefined)) throw usageTotalConflict(kind);
  return usage;
}
