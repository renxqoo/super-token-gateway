import { cacheWritePartitionMatches, type Usage } from "@gateway/ai/values";

export function canEstimateStreamSettlementError(code: string): boolean {
  return (
    code === "stream_interrupted" ||
    code === "stream_truncated" ||
    code === "client_aborted" ||
    code === "upstream_timeout" ||
    code === "upstream_stream_idle_timeout"
  );
}

export function observedPromptCacheTokens(usage: Usage | undefined): bigint | undefined {
  const { cached_input_tokens, cache_write_tokens, cache_write_5m_tokens, cache_write_1h_tokens } =
    usage ?? {};
  if (
    !cacheWritePartitionMatches(
      cache_write_tokens,
      cache_write_5m_tokens,
      cache_write_1h_tokens,
      usage?.cache_write_12h_tokens,
    )
  )
    return;
  if (cache_write_tokens !== undefined)
    return BigInt(cached_input_tokens ?? "0") + BigInt(cache_write_tokens);
  if ((cache_write_5m_tokens === undefined) !== (cache_write_1h_tokens === undefined)) return;
  return (
    BigInt(cached_input_tokens ?? "0") +
    BigInt(cache_write_5m_tokens ?? "0") +
    BigInt(cache_write_1h_tokens ?? "0")
  );
}
