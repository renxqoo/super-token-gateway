export function summarizePromptCache(
  inputTokens: bigint,
  cachedInputTokens: bigint,
  cacheWriteTokens: bigint
) {
  const totalInputTokens = inputTokens + cachedInputTokens + cacheWriteTokens
  return {
    totalInputTokens,
    cacheHitRate:
      totalInputTokens > 0n
        ? Number((cachedInputTokens * 1000n) / totalInputTokens) / 10
        : null,
  }
}
