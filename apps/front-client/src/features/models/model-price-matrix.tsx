import type { Dimension } from '@gateway/ai/values'
import type { MarketplacePricing } from '@/api/marketplace'
import { atomsToDecimal, billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import { SectionCard } from '@/components/page/section-card'
import { dimensionLabels, pricingRows } from './model-pricing'

function unitPrice(
  dimension: string,
  rate: { numerator: string; denominator: string },
  currency: string
) {
  const unit = billingUnitLabel(currency)
  const scale = dimension.endsWith('_tokens') ? 1000000n : 1n
  const amount = BigInt(rate.numerator) * scale
  const divisor = BigInt(rate.denominator)
  if (amount % divisor !== 0n)
    return `${atomsToDecimal(rate.numerator)} ${unit} / ${rate.denominator}`
  const suffix = scale > 1n ? '1M' : dimension === 'images' ? '张' : '1'
  return `${atomsToDecimal(String(amount / divisor))} ${unit} / ${suffix}`
}

export function ModelPriceMatrix({
  pricingByOperation,
}: {
  pricingByOperation: Record<string, MarketplacePricing>
}) {
  const entries = Object.entries(pricingByOperation)
  const hasPrice = entries.some(
    ([, pricing]) => pricingRows(pricing).length > 0
  )
  const hasOverride = entries.some(([, pricing]) => pricing.override_applied)
  return (
    <SectionCard
      title='生效价格矩阵'
      description={
        !hasPrice
          ? '当前账户暂无可显示的价格。'
          : hasOverride
            ? '已应用当前计费账户专属定价。'
            : '按 API 展示生效费率，实际费用以结算为准。'
      }
    >
      {entries.map(([op, pricing]) => {
        const rows = pricingRows(pricing)
        const schedule = pricing.tiered_rates
        return (
          <div
            key={op}
            className='space-y-3 rounded-md border p-3 wrap-anywhere'
          >
            <div className='flex flex-wrap items-center justify-between gap-2'>
              <span className='font-medium'>{op}</span>
              <Badge variant='outline'>
                {billingUnitLabel(pricing.currency)}
              </Badge>
            </div>
            {hasPrice && !rows.length && (
              <p className='text-xs text-muted-foreground'>暂无可显示的价格</p>
            )}
            {schedule?.kind === 'context' && (
              <p className='text-xs text-muted-foreground'>
                按
                {schedule.driver
                  .map((dim) => dimensionLabels[dim] ?? dim)
                  .join('、')}
                之和选档，整次请求按同一档计费。
              </p>
            )}
            {rows.map(({ label, rates }) => (
              <div key={label} className='space-y-2 text-xs'>
                {label && (
                  <h4 className='border-t pt-2 font-semibold'>{label}</h4>
                )}
                {Object.entries(rates).map(([dim, rate]) => (
                  <div
                    key={dim}
                    className='flex flex-wrap items-baseline justify-between gap-x-2 gap-y-1'
                  >
                    <span className='text-muted-foreground'>
                      {dimensionLabels[dim as Dimension] ?? dim}
                    </span>
                    <span className='ms-auto font-mono'>
                      {unitPrice(dim, rate, pricing.currency)}
                    </span>
                  </div>
                ))}
              </div>
            ))}
          </div>
        )
      })}
    </SectionCard>
  )
}
