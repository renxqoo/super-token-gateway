import {
  atomsToDecimal,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { type SettlementCurrency } from '@gateway/kernel'
import { type UsageChartPoint, type UsageDailyRollup } from '@/api/billing'

export const formatUsageCount = (value: number | string | bigint) =>
  BigInt(value).toLocaleString('zh-CN')

export function buildChartPoints(
  items: UsageDailyRollup[],
  currency: SettlementCurrency,
  currencies?: CurrencyCatalog
): UsageChartPoint[] {
  const byDay = new Map<
    string,
    {
      requests: number
      cost: bigint
      input: bigint
      output: bigint
      cacheRead: bigint
      reasoning: bigint
    }
  >()
  for (const row of items) {
    const cur = byDay.get(row.day) ?? {
      requests: 0,
      cost: 0n,
      input: 0n,
      output: 0n,
      cacheRead: 0n,
      reasoning: 0n,
    }
    cur.requests += Number(row.request_count)
    cur.cost += BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    cur.input += BigInt(row.input_tokens)
    cur.output += BigInt(row.output_tokens)
    cur.cacheRead += BigInt(row.cache_read_tokens)
    cur.reasoning += BigInt(row.reasoning_tokens)
    byDay.set(row.day, cur)
  }
  return [...byDay.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([day, agg]) => ({
      bucket: day,
      request_count: agg.requests,
      customer_atoms: agg.cost.toString(),
      customer_decimal: atomsToDecimal(agg.cost, currency, currencies),
      input_tokens: agg.input.toString(),
      output_tokens: agg.output.toString(),
      cached_input_tokens: agg.cacheRead.toString(),
      reasoning_tokens: agg.reasoning.toString(),
    }))
}

export type ModelRollupRow = {
  model_id: string
  requests: bigint
  errors: bigint
  inputTokens: bigint
  outputTokens: bigint
  cacheReadTokens: bigint
  reasoningTokens: bigint
  netCost: bigint
}

export function aggregateByModel(items: UsageDailyRollup[]): ModelRollupRow[] {
  const map = new Map<string, ModelRollupRow>()
  for (const row of items) {
    const cur = map.get(row.model_id) ?? {
      model_id: row.model_id,
      requests: 0n,
      errors: 0n,
      inputTokens: 0n,
      outputTokens: 0n,
      cacheReadTokens: 0n,
      reasoningTokens: 0n,
      netCost: 0n,
    }
    cur.requests += BigInt(row.request_count)
    cur.errors += BigInt(row.error_count)
    cur.inputTokens += BigInt(row.input_tokens)
    cur.outputTokens += BigInt(row.output_tokens)
    cur.cacheReadTokens += BigInt(row.cache_read_tokens)
    cur.reasoningTokens += BigInt(row.reasoning_tokens)
    cur.netCost += BigInt(row.customer_cost_atoms) - BigInt(row.refunded_atoms)
    map.set(row.model_id, cur)
  }
  return [...map.values()].sort((a, b) =>
    b.netCost > a.netCost ? 1 : b.netCost < a.netCost ? -1 : 0
  )
}
