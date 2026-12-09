import { useState } from 'react'
import { dimensions, type Dimension, type Usage } from '@gateway/ai/values'
import { calculateCompiledCostAtoms, compilePricing } from '@gateway/kernel'
import type { MarketplacePricing } from '@/api/marketplace'
import { atomsToDecimal, billingUnitLabel } from '@/lib/money'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SectionCard } from '@/components/page/section-card'

const labels: Partial<Record<Dimension, string>> = {
  input_tokens: '未命中缓存的输入 Token 数',
  output_tokens: '输出 Token 数',
  cached_input_tokens: '缓存命中 Token 数',
  requests: '请求数',
  images: '图像数量',
  audio_seconds: '音频秒数',
  video_seconds: '视频秒数',
  characters: '字符数',
}

const defaults: Usage = {
  input_tokens: '100000',
  output_tokens: '20000',
  requests: '1',
  images: '1',
}

export function ModelCostEstimate({
  pricing,
}: {
  pricing: MarketplacePricing | null
}) {
  const [quantities, setQuantities] = useState<Usage>({})
  const rates = pricing?.effective_rates ?? {}
  const ratedDimensions = dimensions.filter((dimension) => rates[dimension])
  const usage: Usage = {}
  for (const dimension of ratedDimensions) {
    usage[dimension] =
      (quantities[dimension] ?? defaults[dimension])?.trim() || '0'
  }

  let estimate = '—'
  if (pricing && ratedDimensions.length > 0) {
    try {
      const compiled = compilePricing(
        { currency: pricing.currency, rates },
        { derivedRates: true }
      )
      const cost = calculateCompiledCostAtoms(usage, compiled)
      estimate = `${atomsToDecimal(cost.toString())} ${billingUnitLabel(pricing.currency)}`
    } catch {
      estimate = '请输入有效的用量'
    }
  }

  return (
    <SectionCard
      title='实时成本估算器'
      description='按当前账户生效费率估算所填用量的费用。'
    >
      <div className='grid gap-3'>
        {ratedDimensions.map((dimension) => (
          <div className='grid gap-1.5' key={dimension}>
            <Label htmlFor={`calc-${dimension}`}>
              {labels[dimension] ?? dimension}
            </Label>
            <Input
              id={`calc-${dimension}`}
              inputMode={
                dimension === 'audio_seconds' || dimension === 'video_seconds'
                  ? 'decimal'
                  : 'numeric'
              }
              value={quantities[dimension] ?? usage[dimension]}
              onChange={(event) =>
                setQuantities((previous) => ({
                  ...previous,
                  [dimension]: event.target.value,
                }))
              }
            />
          </div>
        ))}
        <div className='rounded-lg border bg-muted/40 p-4'>
          <div className='text-xs text-muted-foreground'>预估总费用</div>
          <output className='mt-1 block font-mono text-2xl font-semibold'>
            {estimate}
          </output>
        </div>
      </div>
    </SectionCard>
  )
}
