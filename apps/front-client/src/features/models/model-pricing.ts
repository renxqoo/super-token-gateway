import { dimensions, type Dimension, type Usage } from '@gateway/ai/values'
import {
  calculateCompiledCostAtoms,
  compilePricing,
  computeCliffDriverSum,
  validateUsage,
  type TieredRates,
} from '@gateway/kernel'
import type { MarketplacePricing } from '@/api/marketplace'
import type { Rates } from '@/api/shared'
import { atomsToDecimal, billingUnitLabel } from '@/lib/money'

export const dimensionLabels: Partial<Record<Dimension, string>> = {
  input_tokens: '未命中缓存的输入 Token 数',
  output_tokens: '输出 Token 数',
  cached_input_tokens: '缓存命中 Token 数',
  cache_write_tokens: '缓存写入总 Token 数',
  cache_write_5m_tokens: '5 分钟缓存写入 Token 数',
  cache_write_1h_tokens: '1 小时缓存写入 Token 数',
  cache_write_12h_tokens: '其中 12 小时缓存写入 Token 数',
  requests: '请求数',
  images: '图像数量',
  audio_seconds: '音频秒数',
  video_seconds: '视频秒数',
  characters: '字符数',
}

export function rateTables(pricing: MarketplacePricing): Rates[] {
  return (
    pricing.tiered_rates?.tiers.map((tier) => tier.rates) ?? [
      pricing.effective_rates,
    ]
  )
}

export function pricingRows(
  pricing: MarketplacePricing
): { label: string; rates: Rates }[] {
  const schedule = pricing.tiered_rates
  if (!schedule)
    return Object.keys(pricing.effective_rates).length
      ? [{ label: '', rates: pricing.effective_rates }]
      : []
  if (schedule.kind === 'image_size') {
    return schedule.tiers.map(({ size, rates }) => ({ label: size, rates }))
  }
  return schedule.tiers.map(({ min_driver, rates }, index) => {
    const next = schedule.tiers[index + 1]
    const lower = BigInt(min_driver).toLocaleString('zh-CN')
    const upper = next && (BigInt(next.min_driver) - 1n).toLocaleString('zh-CN')
    const range = !upper
      ? `≥ ${lower}`
      : index === 0
        ? `≤ ${upper}`
        : `${lower}–${upper}`
    return { label: `上下文 ${range} Token`, rates }
  })
}

export function priceDimensions(pricing: MarketplacePricing) {
  const schedule = pricing.tiered_rates
  const tables = rateTables(pricing)
  return dimensions.filter(
    (dimension) =>
      tables.some((rates) => rates[dimension]) ||
      (schedule?.kind === 'context' && schedule.driver.includes(dimension))
  )
}

function tierIndex(
  schedule: TieredRates | undefined,
  usage: Usage,
  size: string
) {
  if (!schedule) return 0
  if (schedule.kind === 'image_size')
    return schedule.tiers.findIndex((tier) => tier.size === size)
  validateUsage(usage)
  const total = computeCliffDriverSum(
    usage,
    schedule.driver,
    schedule.driver.includes('cache_write_tokens')
  )
  const next = schedule.tiers.findIndex(
    (tier) => BigInt(tier.min_driver) > total
  )
  return (next === -1 ? schedule.tiers.length : next) - 1
}

export function estimateCost(
  pricing: MarketplacePricing,
  usage: Usage,
  size: string
) {
  try {
    const row =
      pricingRows(pricing)[tierIndex(pricing.tiered_rates, usage, size)]
    if (!row) return { amount: '—' }
    const compiled = compilePricing(
      { currency: pricing.currency, rates: row.rates },
      { derivedRates: true }
    )
    const cost = calculateCompiledCostAtoms(usage, compiled)
    return {
      amount: `${atomsToDecimal(cost.toString())} ${billingUnitLabel(pricing.currency)}`,
      tier: row.label,
    }
  } catch {
    return { amount: '请输入有效的用量' }
  }
}
