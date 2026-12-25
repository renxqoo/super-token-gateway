import { type PlaygroundUsage } from '@gateway/ai/playground'
import { type PlaygroundOperation } from '@gateway/ai/values'
import { type CurrencyCatalog } from '@gateway/console-ui/lib/money'
import { type SettlementCurrency } from '@gateway/kernel'
import { type MarketplaceModel } from '@/api/marketplace'
import {
  resolveActiveCardMultiplier,
  sortRateCards,
} from '@/features/models/model-pricing'
import {
  deriveCardFxAtomRatio,
  estimateRateCardCost,
} from '@/features/models/model-pricing-estimate'

export function formatPlaygroundUsageBadge(usage: PlaygroundUsage): string {
  const parts: string[] = []
  if (usage.inputTokens !== undefined) {
    parts.push(`输入 ${usage.inputTokens.toLocaleString('zh-CN')}`)
  }
  if (usage.outputTokens !== undefined) {
    parts.push(`输出 ${usage.outputTokens.toLocaleString('zh-CN')}`)
  }
  if (parts.length === 0 && usage.totalTokens !== undefined) {
    parts.push(`总计 ${usage.totalTokens.toLocaleString('zh-CN')}`)
  }
  if (usage.cacheReadTokens !== undefined && usage.cacheReadTokens > 0) {
    parts.push(`缓存 ${usage.cacheReadTokens.toLocaleString('zh-CN')}`)
  }
  if (usage.reasoningTokens !== undefined && usage.reasoningTokens > 0) {
    parts.push(`推理 ${usage.reasoningTokens.toLocaleString('zh-CN')}`)
  }
  return `Token ${parts.join(' / ')}`
}

export function estimatePlaygroundUsageCost(
  model: MarketplaceModel | undefined,
  operation: PlaygroundOperation,
  usage: PlaygroundUsage | undefined,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog
): string | undefined {
  if (!model?.pricing || !usage) return undefined
  if (
    usage.inputTokens === undefined &&
    usage.outputTokens === undefined &&
    usage.cacheReadTokens === undefined
  ) {
    return undefined
  }
  const sorted = sortRateCards(model.pricing.rate_cards, orgCurrency)
  const card =
    sorted.find((item) => item.operation === operation) ??
    sorted.find((item) => item.operation === '*') ??
    sorted[0]
  if (!card) return undefined

  const fxAtomRatio = deriveCardFxAtomRatio(
    card,
    model.pricing.customer_rates,
    orgCurrency,
    currencies,
    model.pricing.fx_atom_rates,
    model.pricing.display_currency
  )
  const multiplier = resolveActiveCardMultiplier(
    model.pricing.time_window_modifiers,
    card
  )
  const result = estimateRateCardCost({
    card,
    usage: {
      input_tokens: String(usage.inputTokens ?? 0),
      output_tokens: String(usage.outputTokens ?? 0),
      ...(usage.cacheReadTokens !== undefined
        ? { cached_input_tokens: String(usage.cacheReadTokens) }
        : {}),
      ...(usage.cacheWriteTokens !== undefined
        ? { cache_write_tokens: String(usage.cacheWriteTokens) }
        : {}),
      ...(usage.cacheWrite5mTokens !== undefined
        ? { cache_write_5m_tokens: String(usage.cacheWrite5mTokens) }
        : {}),
      ...(usage.cacheWrite1hTokens !== undefined
        ? { cache_write_1h_tokens: String(usage.cacheWrite1hTokens) }
        : {}),
      ...(usage.reasoningTokens !== undefined
        ? { reasoning_tokens: String(usage.reasoningTokens) }
        : {}),
    },
    matrixIndex: card.pricing_spec.matrix?.length ? 0 : null,
    multiplier,
    fxAtomRatio,
    outputCurrency: fxAtomRatio ? orgCurrency : card.currency,
    currencies,
    modelPublicId: model.public_id,
  })
  if (result.formulaUnavailableReason) return undefined
  return result.formattedTotal
}
