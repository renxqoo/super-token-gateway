import {
  providerInputs,
  declaredCacheMiss,
  includedPromptWrites,
  observedOutputUsageFloor,
  estimateUncachedInput,
  retainInputEvidence,
} from "./usage-input.ts";
import { countHostedToolOutputs } from "./usage-tool-outputs.ts";
import { hasExactLiterals } from "./json.ts";
import { agree, partitionQuantity, quantity } from "./usage-quantities.ts";
import type { Operation, UsageDialect, Usage } from "../values/vocabulary.ts";
import { ModelError } from "../values/errors.ts";
import { modalityUsageConflicts } from "./usage-modalities.ts";
import { asRecord, usageTotalConflict } from "./usage-cache.ts";

export function searchRequests(tools: unknown) {
  const search = asRecord(asRecord(tools)?.web_search);
  return search && quantity(search, "num_requests");
}

export function nestedStreamPayload(body: Record<string, unknown>, operation: Operation) {
  if (operation === "responses") return asRecord(body.response);
  if (operation === "messages") return asRecord(body.message);
}

export function responseUsagePayload(
  body: Record<string, unknown>,
  response: Record<string, unknown>,
) {
  const usage = asRecord(response.usage) ?? asRecord(body.usage);
  if (!usage) return response;
  const outer = searchRequests(body.tool_usage);
  const inner = outer === undefined ? undefined : searchRequests(response.tool_usage);
  agree(outer, inner);
  const tools = outer !== undefined && inner === undefined ? body.tool_usage : response.tool_usage;
  if (usage === response.usage && tools === response.tool_usage) return response;
  return { ...response, usage, tool_usage: tools };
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

function completeOpenAICachePartition(usage: Usage, total: string | undefined): Usage {
  const { output_tokens: output, cached_input_tokens: hit } = usage;
  if (total === undefined || output === undefined || hit !== undefined) return usage;
  const miss = declaredCacheMiss(usage);
  if (miss === undefined) return usage;
  agree(usage.input_tokens, miss);
  const cached = BigInt(total) - BigInt(output) - BigInt(miss) - includedPromptWrites(usage);
  if (cached < 0n) throw usageTotalConflict("openai");
  return retainInputEvidence(usage, {
    ...usage,
    input_tokens: miss,
    cached_input_tokens: String(cached),
  });
}

export function completeFinalTokenUsage(
  usage: Usage | undefined,
  total: string | undefined,
  kind: UsageDialect,
  canDeriveCacheHits = true,
): Usage | undefined {
  if (!usage || total === undefined) return usage;
  if (kind === "openai" && canDeriveCacheHits) usage = completeOpenAICachePartition(usage, total);
  const missing =
    kind === "openai" && usage.input_tokens === undefined ? "input_tokens" : "output_tokens";
  const known = missing === "input_tokens" ? usage.output_tokens : usage.input_tokens;
  if (
    kind === "openai" &&
    usage.output_tokens !== undefined &&
    usage.cached_input_tokens === undefined &&
    usage.input_tokens === "0" &&
    usage.output_tokens === total
  ) {
    providerInputs.set(usage, { ...providerInputs.get(usage), prompt: "0" });
  }
  if (usage[missing] !== undefined || known === undefined) return usage;
  const derived =
    BigInt(total) -
    BigInt(known) -
    BigInt(usage.cached_input_tokens ?? "0") -
    includedPromptWrites(usage);
  const floor =
    missing === "input_tokens" ? estimateUncachedInput(usage, 0n) : observedOutputUsageFloor(usage);
  if (derived < floor) return usage;
  const completed = retainInputEvidence(usage, { ...usage, [missing]: derived.toString() });
  if (missing === "input_tokens")
    providerInputs.set(completed, {
      ...providerInputs.get(usage),
      prompt: String(BigInt(total) - BigInt(known)),
    });
  return completed;
}

export function extractExtendedToolUsage(
  value: Record<string, unknown>,
  raw: Record<string, unknown>,
  kind: UsageDialect,
  read: (key: string) => string | undefined,
  envelope?: Record<string, unknown>,
): {
  webSearchCalls?: string | undefined;
  codeInterpreterSessions?: string | undefined;
  fileSearchCalls?: string | undefined;
  searchUnits?: string | undefined;
  pages?: string | undefined;
} {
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
  return {
    webSearchCalls,
    codeInterpreterSessions,
    fileSearchCalls: fileSearchRaw ?? outputFileSearch,
    searchUnits: read("search_units"),
    pages: read("pages"),
  };
}
