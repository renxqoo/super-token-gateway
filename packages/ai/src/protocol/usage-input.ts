import type { Usage } from "../values/vocabulary.ts";
import {
  minimumMediaOutput,
  minimumOrdinaryMediaInput,
  type NativeMedia,
} from "./usage-modalities.ts";

type ProviderInputEvidence = {
  prompt: string | undefined;
  partitionFloor?: Pick<Usage, "input_tokens" | "cached_input_tokens">;
  tool?: string | undefined;
  hit?: string | undefined;
  miss?: string | undefined;
  includedWrites?: string | undefined;
  nativeMedia?: NativeMedia | undefined;
  gemini?: true | undefined;
  geminiCandidates?: string | undefined;
};
export const providerInputs = new WeakMap<Usage, ProviderInputEvidence>();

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

export function observedPartitionFloor(usage: Usage) {
  return providerInputs.get(usage)?.partitionFloor;
}

export function confirmedPromptTokens(usage: Usage): string | undefined {
  return providerInputs.get(usage)?.prompt;
}

export function completesSplitPrompt(prior: Usage | undefined, fresh: Usage | undefined) {
  const earlier = prior && providerInputs.get(prior);
  const last = fresh && providerInputs.get(fresh);
  return (
    earlier?.prompt !== undefined &&
    last?.prompt === undefined &&
    ((earlier.hit !== undefined && last?.miss !== undefined) ||
      (earlier.miss !== undefined && last?.hit !== undefined))
  );
}

export function withoutPromptPartition(usage: Usage): Usage {
  const { input_tokens: _input, cached_input_tokens: _cached, ...rest } = usage;
  const evidence = providerInputs.get(usage);
  if (evidence)
    providerInputs.set(rest, { ...evidence, prompt: undefined, miss: undefined, hit: undefined });
  return rest;
}
