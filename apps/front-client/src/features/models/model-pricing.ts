import { type SettlementCurrency } from '@gateway/kernel'
import {
  type MarketplaceModel,
  type ModelPricingRates,
} from '@/api/marketplace'
import {
  formatPerMillionRate,
  groupThousands,
  parseRatePerMillionNumber,
} from '@/lib/money'

export type RateDimensionKey = keyof ModelPricingRates

export const rateDimensionMeta: {
  key: RateDimensionKey
  label: string
  perUnitLabel: string
}[] = [
  { key: 'input', label: '输入 Token', perUnitLabel: '每 1M Tokens' },
  { key: 'output', label: '输出 Token', perUnitLabel: '每 1M Tokens' },
  { key: 'cache_read', label: '缓存读取', perUnitLabel: '每 1M Tokens' },
  {
    key: 'cache_write_5m',
    label: '缓存写入 (5m)',
    perUnitLabel: '每 1M Tokens',
  },
  {
    key: 'cache_write_1h',
    label: '缓存写入 (1h)',
    perUnitLabel: '每 1M Tokens',
  },
  { key: 'reasoning', label: '推理 Token', perUnitLabel: '每 1M Tokens' },
  { key: 'image', label: '图像输出', perUnitLabel: '每单位' },
]

export function resolveModelRates(
  model: MarketplaceModel,
  currency: SettlementCurrency
): {
  rates: ModelPricingRates | null
  effectiveCurrency: SettlementCurrency
  fallbackToUsd: boolean
} {
  if (!model.pricing) {
    return { rates: null, effectiveCurrency: currency, fallbackToUsd: false }
  }
  if (currency === 'POINTS') {
    if (model.pricing.customer_rates_points) {
      return {
        rates: model.pricing.customer_rates_points,
        effectiveCurrency: 'POINTS',
        fallbackToUsd: false,
      }
    }
    return {
      rates: model.pricing.customer_rates_usd,
      effectiveCurrency: 'USD',
      fallbackToUsd: true,
    }
  }
  return {
    rates: model.pricing.customer_rates_usd,
    effectiveCurrency: 'USD',
    fallbackToUsd: false,
  }
}

export function formatModelRate(
  rates: ModelPricingRates | null,
  key: RateDimensionKey,
  currency: SettlementCurrency
): string {
  if (!rates?.[key]) return '—'
  return formatPerMillionRate(rates[key], currency)
}

export function estimateModelCost(
  rates: ModelPricingRates | null,
  currency: SettlementCurrency,
  usage: {
    inputTokens: number
    outputTokens: number
    cacheReadTokens: number
    reasoningTokens: number
  }
): string {
  if (!rates) return '—'
  const add = (tokens: number, rawRate: string | undefined) => {
    const rate = parseRatePerMillionNumber(rawRate)
    if (rate === null || !Number.isFinite(tokens) || tokens <= 0) return 0
    return (tokens / 1_000_000) * rate
  }
  const total =
    add(usage.inputTokens, rates.input) +
    add(usage.outputTokens, rates.output) +
    add(usage.cacheReadTokens, rates.cache_read) +
    add(usage.reasoningTokens, rates.reasoning)
  const formatted =
    total === 0
      ? '0.00'
      : total >= 1
        ? groupThousands(total.toFixed(4).replace(/0+$/, '').replace(/\.$/, ''))
        : total >= 0.0001
          ? total.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
          : total.toPrecision(3)
  return currency === 'USD' ? `$${formatted}` : `${formatted} pts`
}
