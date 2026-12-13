import { dimensions, type Dimension, type Usage } from "../values/vocabulary.ts";
import {
  declaredCacheMiss,
  hasIncludedPromptWrites,
  includedPromptWrites,
  usageTotalConflict,
  usageTotalConflicts,
} from "./usage.ts";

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

export function createOpenAIStreamTotals() {
  let total: string | undefined;
  let verified = false;
  let inlineTotal: string | undefined;
  const previous: Partial<Record<Counter, bigint>> = {};
  function remember(key: Counter, value: bigint | undefined) {
    if (value === undefined) return;
    if (previous[key] !== undefined && value < previous[key]) throw usageTotalConflict("openai");
    previous[key] = value;
  }

  return {
    get total() {
      return total ?? inlineTotal;
    },
    observe(
      usage: Usage,
      declared: string | undefined,
      finalOutput: boolean,
      inline: boolean,
      fresh: Usage | undefined,
      aliases: Usage | undefined,
    ) {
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
        declared !== undefined ||
        fresh?.output_tokens !== undefined ||
        aliases?.output_tokens !== undefined
      )
        inlineTotal = undefined;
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
