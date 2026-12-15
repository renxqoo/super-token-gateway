import type { UsageModelSummary } from './core-analytics-contract';

export function modelUsageShares(models: readonly UsageModelSummary[]) {
  const totalCharge = models.reduce((sum, item) => sum + BigInt(item.chargeMicro), 0n);
  const totalTokens = models.reduce((sum, item) => sum + BigInt(item.tokens), 0n);
  const useCharge = totalCharge > 0n && models.every((item) => BigInt(item.chargeMicro) >= 0n);
  const denominator = useCharge ? totalCharge : totalTokens;
  return {
    totalCharge,
    totalTokens,
    useCharge,
    hasShare: denominator > 0n,
    percent(item: UsageModelSummary) {
      const value = BigInt(useCharge ? item.chargeMicro : item.tokens);
      return denominator > 0n ? Number((value * 10000n) / denominator) / 100 : 0;
    },
  };
}
