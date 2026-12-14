import { agree } from "./usage-quantities.ts";
import { dimensions, type Dimension, type Usage } from "../values/vocabulary.ts";
import { completeFinalTokenUsage, usageTotalConflict, usageTotalConflicts } from "./usage.ts";
import {
  confirmedPromptTokens,
  completesSplitPrompt,
  declaredCacheMiss,
  hasIncludedPromptWrites,
  includedPromptWrites,
  providerInputs,
} from "./usage-input.ts";

const counters = [
  "prompt",
  "output",
  "cached",
  "reasoning",
  "uncached",
  "ordinary",
  "nonWrite",
  "visible",
  "writes",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
] as const;
type Counter = (typeof counters)[number] | Dimension;

const partitioned = new Set<Dimension>([
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_write_tokens",
  "cache_write_5m_tokens",
  "cache_write_1h_tokens",
  "audio_ms",
  "video_ms",
  "audio_seconds",
  "video_seconds",
]);
const independent = dimensions.filter((key) => !partitioned.has(key));

function duration(seconds: string | undefined, milliseconds: string | undefined) {
  if (seconds === undefined)
    return milliseconds === undefined ? undefined : BigInt(milliseconds) * 10n ** 15n;
  const [whole, fraction = ""] = seconds.split(".");
  return BigInt(whole + fraction.padEnd(18, "0"));
}

function snapshotPrompt(
  usage: Usage | undefined,
  total: string | undefined,
  aliases: Usage | undefined,
) {
  const prompt = usage && confirmedPromptTokens(usage);
  const output = agree(usage?.output_tokens, aliases?.output_tokens);
  if (total === undefined || output === undefined) return count(prompt);
  const inferred = BigInt(total) - BigInt(output);
  if (inferred < 0n || (prompt !== undefined && BigInt(prompt) !== inferred))
    throw usageTotalConflict("openai");
  return inferred;
}

export function createOpenAIStreamTotals() {
  let total: string | undefined;
  let verified = false;
  let inlineTotal: string | undefined;
  let partitionTotal: string | undefined;
  let hasFinalMiss = false;
  let hasFinalOutput = false;
  let started = false;
  let needsPartition = false;
  let provisionalMiss = false;
  const previous: Partial<Record<Counter, bigint>> = {};
  function remember(key: Counter, value: bigint | undefined) {
    if (value === undefined) return;
    if (previous[key] !== undefined && value < previous[key]) throw usageTotalConflict("openai");
    previous[key] = value;
  }

  function observeFloor(key: "prompt" | "cached" | "uncached", value: bigint | undefined) {
    if (value !== undefined && value > (previous[key] ?? -1n)) previous[key] = value;
  }

  return {
    observePartitionSample(
      usage: Usage | undefined,
      total: string | undefined,
      aliases: Usage | undefined,
    ) {
      const prompt = snapshotPrompt(usage, total, aliases);
      const hit = count(agree(usage?.cached_input_tokens, aliases?.cached_input_tokens));
      const miss = count(agree(usage && declaredCacheMiss(usage), aliases?.input_tokens));
      if (
        prompt !== undefined &&
        ((hit ?? 0n) + (miss ?? 0n) > prompt ||
          (hit !== undefined && miss !== undefined && hit + miss !== prompt))
      )
        throw usageTotalConflict("openai");
      observeFloor("prompt", prompt);
      observeFloor(
        "cached",
        hit ?? (prompt !== undefined && miss !== undefined ? prompt - miss : undefined),
      );
      observeFloor(
        "uncached",
        miss ?? (prompt !== undefined && hit !== undefined ? prompt - hit : undefined),
      );
    },
    preparePartition(
      prior: Usage | undefined,
      fresh: Usage | undefined,
      declared: string | undefined,
      aliases: Usage | undefined,
    ) {
      const prompt = snapshotPrompt(fresh, declared, aliases);
      const changed =
        started &&
        ((declared !== undefined && partitionTotal !== undefined && partitionTotal !== declared) ||
          (prompt !== undefined && previous.prompt !== undefined && prompt !== previous.prompt));
      const first = !started;
      started = true;
      if (first && prior) provisionalMiss = declaredCacheMiss(prior) !== undefined;
      if (changed) {
        needsPartition = previous.cached !== undefined || previous.uncached !== undefined;
        hasFinalMiss = false;
        hasFinalOutput = false;
      }
      if (
        (fresh &&
          (declaredCacheMiss(fresh) !== undefined || fresh.cached_input_tokens !== undefined)) ||
        aliases?.cached_input_tokens !== undefined
      ) {
        provisionalMiss = false;
        needsPartition = false;
      }
      if (first && declared === undefined && completesSplitPrompt(prior, fresh)) return false;
      return first || changed;
    },
    validatePartition(raw: Usage | undefined, usage: Usage | undefined) {
      if (!started) return;
      if (
        needsPartition ||
        (provisionalMiss && raw?.input_tokens === undefined && this.total !== undefined)
      )
        throw usageTotalConflict("openai");
      if (usage?.input_tokens === undefined) return;
      const prompt =
        BigInt(usage.input_tokens) +
        BigInt(usage.cached_input_tokens ?? "0") +
        includedPromptWrites(usage);
      if (
        prompt < (previous.uncached ?? 0n) + (previous.cached ?? 0n) ||
        prompt < (previous.prompt ?? 0n)
      )
        throw usageTotalConflict("openai");
      const evidence = providerInputs.get(usage);
      if (
        usage.cached_input_tokens === undefined &&
        evidence &&
        (previous.cached || previous.uncached)
      ) {
        evidence.partitionFloor = {
          ...(previous.cached && { cached_input_tokens: String(previous.cached) }),
          ...(previous.uncached && { input_tokens: String(previous.uncached) }),
        };
      }
    },
    get total() {
      return total ?? inlineTotal;
    },
    get canDeriveCacheHits() {
      return hasFinalMiss && hasFinalOutput;
    },
    observe(
      usage: Usage,
      declared: string | undefined,
      finalOutput: boolean,
      inline: boolean,
      fresh: Usage | undefined,
      aliases: Usage | undefined,
    ) {
      if (declared !== undefined) {
        if (partitionTotal !== undefined && partitionTotal !== declared) {
          hasFinalMiss = false;
          hasFinalOutput = false;
        }
        partitionTotal = declared;
      }
      const freshOutput =
        fresh?.output_tokens !== undefined || aliases?.output_tokens !== undefined;
      if (!inline && (declared !== undefined || freshOutput)) inlineTotal = undefined;
      hasFinalOutput ||= freshOutput;
      if (fresh && declaredCacheMiss(fresh) !== undefined) hasFinalMiss = true;
      if (
        finalOutput &&
        (this.canDeriveCacheHits ||
          (started && usage.cached_input_tokens !== undefined && hasFinalOutput))
      )
        usage = completeFinalTokenUsage(
          usage,
          declared ?? total ?? inlineTotal,
          "openai",
          this.canDeriveCacheHits,
        )!;
      const input = usage.input_tokens === undefined ? undefined : BigInt(usage.input_tokens);
      const cached =
        usage.cached_input_tokens === undefined ? undefined : BigInt(usage.cached_input_tokens);
      const output =
        finalOutput && usage.output_tokens !== undefined ? BigInt(usage.output_tokens) : undefined;
      const reasoning =
        usage.reasoning_tokens === undefined ? undefined : BigInt(usage.reasoning_tokens);
      const writes = includedPromptWrites(usage);
      const nonHit = input === undefined ? undefined : input + writes;
      const prompt = nonHit === undefined ? undefined : nonHit + (cached ?? 0n);
      const miss = declaredCacheMiss(usage);
      const counts = {
        prompt,
        output,
        cached,
        reasoning,
        uncached:
          miss !== undefined ? BigInt(miss) + writes : cached === undefined ? undefined : nonHit,
        nonWrite:
          hasIncludedPromptWrites(usage) && prompt !== undefined ? prompt - writes : undefined,
        ordinary: hasIncludedPromptWrites(usage)
          ? miss !== undefined
            ? BigInt(miss)
            : cached === undefined
              ? undefined
              : input
          : undefined,
        visible: output !== undefined && reasoning !== undefined ? output - reasoning : undefined,
        writes,
        cache_write_5m_tokens: writes > 0n ? count(usage.cache_write_5m_tokens) : undefined,
        cache_write_1h_tokens: writes > 0n ? count(usage.cache_write_1h_tokens) : undefined,
      };
      for (const key of counters) remember(key, counts[key]);
      for (const key of independent) remember(key, count(usage[key] ?? aliases?.[key]));
      remember("audio_seconds", duration(usage.audio_seconds, usage.audio_ms ?? aliases?.audio_ms));
      remember("video_seconds", duration(usage.video_seconds, usage.video_ms ?? aliases?.video_ms));

      const complete = prompt !== undefined && output !== undefined;
      if (inline) {
        inlineTotal = declared ?? inlineTotal;
        if (usageTotalConflicts(usage, inlineTotal, complete)) throw usageTotalConflict("openai");
        return;
      }
      if (
        declared === undefined &&
        total !== undefined &&
        verified &&
        complete &&
        aliases?.input_tokens === undefined &&
        aliases?.cached_input_tokens === undefined &&
        aliases?.output_tokens === undefined &&
        (fresh?.input_tokens !== undefined || fresh?.output_tokens !== undefined)
      ) {
        const sum = prompt + output;
        if (sum > BigInt(total)) declared = sum.toString();
      }
      if (
        declared !== undefined &&
        total !== undefined &&
        declared !== total &&
        (!verified || !complete || BigInt(declared) <= BigInt(total))
      )
        throw usageTotalConflict("openai");
      if (usageTotalConflicts(usage, declared ?? total ?? inlineTotal, complete))
        throw usageTotalConflict("openai");
      total = declared ?? total;
      if (total !== undefined && complete) verified = true;
    },
  };
}

function count(value: string | undefined): bigint | undefined {
  return value === undefined ? undefined : BigInt(value);
}
