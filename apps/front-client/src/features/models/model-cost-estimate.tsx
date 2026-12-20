import { useState } from 'react'
import type { Usage } from '@gateway/ai/values'
import type { MarketplacePricing } from '@/api/marketplace'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { SectionCard } from '@/components/page/section-card'
import { dimensionLabels, estimateCost, priceDimensions } from './model-pricing'

const defaults: Usage = {
  input_tokens: '100000',
  output_tokens: '20000',
  requests: '1',
  images: '1',
}

export function ModelCostEstimate({
  pricingByOperation,
}: {
  pricingByOperation: Record<string, MarketplacePricing>
}) {
  const [quantities, setQuantities] = useState<Usage>({})
  const [operation, setOperation] = useState('')
  const [size, setSize] = useState('1K')
  const operations = Object.keys(pricingByOperation)
  const selected = operations.includes(operation) ? operation : operations[0]
  const pricing = pricingByOperation[selected]
  const schedule = pricing?.tiered_rates
  const ratedDimensions = pricing ? priceDimensions(pricing) : []
  const usage: Usage = {}
  for (const dimension of ratedDimensions) {
    usage[dimension] =
      (quantities[dimension] ?? defaults[dimension])?.trim() || '0'
  }

  const estimate = pricing
    ? estimateCost(pricing, usage, size)
    : { amount: '—' }

  return (
    <SectionCard
      title='实时成本估算器'
      description='按当前账户生效费率估算所填用量的费用。'
    >
      <div className='grid grid-cols-1 gap-3'>
        {operations.length > 1 && (
          <div
            className='flex flex-wrap gap-2'
            role='group'
            aria-label='估算 API'
          >
            {operations.map((op) => (
              <Button
                key={op}
                size='sm'
                variant={selected === op ? 'default' : 'outline'}
                aria-pressed={selected === op}
                onClick={() => setOperation(op)}
              >
                {op}
              </Button>
            ))}
          </div>
        )}
        {schedule?.kind === 'image_size' && (
          <fieldset className='space-y-2'>
            <legend className='text-sm font-medium'>图像尺寸</legend>
            <div className='flex flex-wrap gap-2'>
              {schedule.tiers.map((tier) => (
                <Button
                  key={tier.size}
                  size='sm'
                  variant={size === tier.size ? 'default' : 'outline'}
                  aria-pressed={size === tier.size}
                  onClick={() => setSize(tier.size)}
                >
                  {tier.size}
                </Button>
              ))}
            </div>
            <p className='text-xs text-muted-foreground'>
              按最长边分档，超过 1536 像素为 2K，超过 3072 像素为 4K。
            </p>
          </fieldset>
        )}
        {ratedDimensions.map((dimension) => (
          <div className='grid gap-1.5' key={dimension}>
            <Label htmlFor={`calc-${dimension}`}>
              {dimensionLabels[dimension] ?? dimension}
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
        <div className='rounded-lg border bg-muted/40 p-4 wrap-anywhere'>
          <div className='text-xs text-muted-foreground'>预估总费用</div>
          <output className='mt-1 block font-mono text-2xl font-semibold'>
            {estimate.amount}
          </output>
          {estimate.tier && (
            <p className='mt-1 text-xs text-muted-foreground'>
              当前档位 · {estimate.tier}
            </p>
          )}
        </div>
      </div>
    </SectionCard>
  )
}
