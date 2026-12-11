import type { Dimension, Usage } from "@gateway/ai/values";
import { DomainError } from "../errors.ts";
import { compareRational } from "./rational.ts";
import type { CompiledRateCard } from "./compiler.ts";

const inputDimensions = ["audio_input_tokens", "image_input_tokens", "video_input_tokens"] as const;
const outputDimensions = ["audio_output_tokens", "image_output_tokens"] as const;

export function flatPartitionedOutputUpperBound(usage: Usage, card: CompiledRateCard) {
  const ordinary = card.rates.output_tokens;
  if (
    card.raw.media_pricing !== "partitioned" ||
    !ordinary ||
    usage.output_tokens === undefined ||
    card.cliff ||
    card.reasoningRate ||
    ["output_tokens", ...outputDimensions].some(
      (dim) => card.progressive[dim as Dimension] || card.quantizers[dim as Dimension],
    )
  )
    return undefined;
  const media = outputDimensions
    .flatMap((dim) => {
      const rate = card.rates[dim];
      return rate && usage[dim] !== undefined ? [{ dim, rate, limit: BigInt(usage[dim]) }] : [];
    })
    .sort((a, b) => compareRational(b.rate, a.rate));
  if (media.length === 0) return undefined;
  let remaining = BigInt(usage.output_tokens);
  const physicalUsage = { ...usage };
  for (const item of media) {
    const selected =
      compareRational(item.rate, ordinary) < 0
        ? 0n
        : item.limit < remaining
          ? item.limit
          : remaining;
    remaining -= selected;
    physicalUsage[item.dim] = selected.toString();
  }
  return { physicalUsage, ratedUsage: { ...physicalUsage, output_tokens: remaining.toString() } };
}

export function partitionMediaUsage(
  usage: Usage,
  hasRate: (dimension: Dimension) => boolean,
  pricesReasoning: boolean,
): Usage {
  const split = (dimensions: readonly Dimension[]) =>
    dimensions.reduce(
      (sum, dimension) => sum + (hasRate(dimension) ? BigInt(usage[dimension] ?? "0") : 0n),
      0n,
    );
  const input = split(inputDimensions);
  const output = split(outputDimensions);
  if (input === 0n && output === 0n) return usage;
  const cache =
    BigInt(usage.cached_input_tokens ?? "0") +
    BigInt(usage.cache_write_tokens ?? "0") +
    BigInt(usage.cache_write_5m_tokens ?? "0") +
    BigInt(usage.cache_write_1h_tokens ?? "0");
  const splitInput = usage.input_tokens !== undefined && hasRate("input_tokens");
  const splitOutput =
    usage.output_tokens !== undefined && (hasRate("output_tokens") || pricesReasoning);
  const ordinaryInput = BigInt(usage.input_tokens ?? "0") - input;
  const ordinaryOutput = BigInt(usage.output_tokens ?? "0") - output;
  const reasoning = pricesReasoning ? BigInt(usage.reasoning_tokens ?? "0") : 0n;
  if (
    (splitInput && input > 0n && (cache > 0n || ordinaryInput < 0n)) ||
    (splitOutput && ordinaryOutput < reasoning)
  )
    throw new DomainError(
      "invalid_upstream_usage",
      "Provider usage does not establish disjoint media and ordinary token counts",
    );
  return {
    ...usage,
    ...(splitInput && { input_tokens: ordinaryInput.toString() }),
    ...(splitOutput && { output_tokens: ordinaryOutput.toString() }),
  };
}
