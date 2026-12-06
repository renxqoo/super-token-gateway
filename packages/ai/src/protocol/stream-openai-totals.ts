import type { Usage } from "../values/vocabulary.ts";
import { declaredCacheMiss, usageTotalConflict, usageTotalConflicts } from "./usage.ts";

const counters = ["prompt", "output", "cached", "reasoning", "uncached", "visible"] as const;
type Counter = (typeof counters)[number];

export function createOpenAIStreamTotals() {
  let total: string | undefined;
  let verified = false;
  let inlineTotal: string | undefined;
  const previous: Partial<Record<Counter, bigint>> = {};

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
      const prompt = input === undefined ? undefined : input + (cached ?? 0n);
      const miss = declaredCacheMiss(usage);
      const counts = {
        prompt,
        output,
        cached,
        reasoning,
        uncached: miss !== undefined ? BigInt(miss) : cached === undefined ? undefined : input,
        visible: output !== undefined && reasoning !== undefined ? output - reasoning : undefined,
      };
      for (const key of counters) {
        const count = counts[key];
        if (count === undefined) continue;
        if (previous[key] !== undefined && count < previous[key])
          throw usageTotalConflict("openai");
        previous[key] = count;
      }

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
