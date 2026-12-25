import { useMemo, useState } from 'react'
import { type Dimension } from '@gateway/ai/values'
import {
  currencyBadgeLabel,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import { SectionCard } from '@gateway/console-ui/page/section-card'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import { Input } from '@gateway/console-ui/ui/input'
import { Label } from '@gateway/console-ui/ui/label'
import { type Rational, type SettlementCurrency } from '@gateway/kernel'
import { Sparkles } from 'lucide-react'
import { type MarketplaceModelPricing } from '@/api/marketplace'
import {
  buildDisplayFallbackCard,
  modifierAppliesToCard,
  sortRateCards,
} from './model-pricing'
import {
  defaultUsageForDimension,
  deriveCardFxAtomRatio,
  estimateRateCardCost,
  getRateCardInputDimensions,
  type RateUsageInputs,
} from './model-pricing-estimate'
import {
  dimensionLabel,
  formatMatrixMatchLabel,
  formatModifierMultiplier,
  formatQuantizer,
  isDecimalUsageDimension,
  operationLabel,
} from './model-pricing-format'

type ModelCostEstimateProps = {
  pricing: MarketplaceModelPricing | null
  orgCurrency: SettlementCurrency
  currencies?: CurrencyCatalog
  modelPublicId?: string
}

export function ModelCostEstimate({
  pricing,
  orgCurrency,
  currencies,
  modelPublicId,
}: ModelCostEstimateProps) {
  const cards = useMemo(() => {
    if (pricing?.rate_cards?.length) {
      return sortRateCards(pricing.rate_cards, orgCurrency)
    }
    const fallback = buildDisplayFallbackCard(pricing, currencies)
    return fallback ? [fallback] : []
  }, [pricing, orgCurrency, currencies])

  const [selectedCardId, setSelectedCardId] = useState<string>('')
  const [matrixIndexByCard, setMatrixIndexByCard] = useState<
    Record<string, number>
  >({})
  const [selectedModifierId, setSelectedModifierId] = useState<string>('PEAK')
  const [quantities, setQuantities] = useState<RateUsageInputs>({})

  const activeCard =
    cards.find((card) => card.id === selectedCardId) ?? cards[0] ?? null

  const matrix = activeCard?.pricing_spec.matrix ?? []
  const rawMatrixIdx = activeCard ? (matrixIndexByCard[activeCard.id] ?? 0) : 0
  const activeMatrixIndex =
    matrix.length > 0 ? Math.min(rawMatrixIdx, matrix.length - 1) : null
  const activeMatrixEntry =
    activeMatrixIndex !== null ? matrix[activeMatrixIndex] : undefined

  const applicableModifiers = useMemo(() => {
    if (!activeCard) return []
    return (pricing?.time_window_modifiers ?? []).filter(
      (mod) =>
        mod.kind === 'MULTIPLIER' &&
        Boolean(mod.multiplier_numerator && mod.multiplier_denominator) &&
        modifierAppliesToCard(mod, activeCard)
    )
  }, [pricing, activeCard])

  const activeModifier =
    selectedModifierId !== 'PEAK'
      ? (applicableModifiers.find((mod) => mod.id === selectedModifierId) ??
        null)
      : null

  const inputDimensions = useMemo(
    () =>
      activeCard
        ? getRateCardInputDimensions(activeCard, activeMatrixIndex)
        : [],
    [activeCard, activeMatrixIndex]
  )

  const activeQuantizers = useMemo(
    () => ({
      ...(activeCard?.pricing_spec.quantizers ?? {}),
      ...(activeMatrixEntry?.quantizers ?? {}),
    }),
    [activeCard, activeMatrixEntry]
  )

  const effectiveUsage = useMemo(() => {
    const next: RateUsageInputs = {}
    for (const dim of inputDimensions) {
      const q =
        dim !== 'reasoning_tokens'
          ? activeQuantizers[dim as Dimension]
          : undefined
      next[dim] = quantities[dim] ?? defaultUsageForDimension(dim, q)
    }
    return next
  }, [inputDimensions, quantities, activeQuantizers])

  const fxAtomRatio = useMemo(() => {
    if (!activeCard) return null
    return deriveCardFxAtomRatio(
      activeCard,
      pricing?.customer_rates ?? null,
      orgCurrency,
      currencies,
      pricing?.fx_atom_rates,
      pricing?.display_currency
    )
  }, [activeCard, pricing, orgCurrency, currencies])

  const multiplier = useMemo<Rational | null>(
    () =>
      activeModifier?.multiplier_numerator &&
      activeModifier.multiplier_denominator
        ? {
            numerator: activeModifier.multiplier_numerator,
            denominator: activeModifier.multiplier_denominator,
          }
        : null,
    [activeModifier]
  )

  const estimate = useMemo(() => {
    if (!activeCard) return null
    return estimateRateCardCost({
      card: activeCard,
      usage: effectiveUsage,
      matrixIndex: activeMatrixIndex,
      multiplier,
      fxAtomRatio,
      outputCurrency: fxAtomRatio ? orgCurrency : activeCard.currency,
      currencies,
      modelPublicId,
    })
  }, [
    activeCard,
    effectiveUsage,
    activeMatrixIndex,
    multiplier,
    fxAtomRatio,
    orgCurrency,
    currencies,
    modelPublicId,
  ])

  const hasTextPreset =
    inputDimensions.includes('input_tokens') &&
    inputDimensions.includes('output_tokens')
  const hasVideoPreset = inputDimensions.includes('video_seconds')
  const hasImagePreset = inputDimensions.includes('images')

  return (
    <SectionCard
      title='费用估算器'
      description={
        activeCard
          ? `实时按 ${operationLabel(activeCard.operation)} 生效规则估算推理费用（含阶梯、规格矩阵、起算量化与峰谷折扣）。`
          : '该模型暂未发布计费价卡，无法进行费用估算。'
      }
    >
      {!activeCard || !estimate ? (
        <p className='text-sm text-muted-foreground'>暂无可估算的定价规则。</p>
      ) : (
        <div className='space-y-4'>
          {cards.length > 1 && (
            <div className='space-y-1.5'>
              <div className='text-xs font-medium text-muted-foreground'>
                选择估算操作 / 价卡
              </div>
              <div
                className='flex flex-wrap gap-1.5'
                role='group'
                aria-label='选择估算价卡'
              >
                {cards.map((card) => {
                  const selected = card.id === activeCard.id
                  return (
                    <Button
                      key={card.id}
                      type='button'
                      size='sm'
                      variant={selected ? 'default' : 'outline'}
                      aria-pressed={selected}
                      onClick={() => setSelectedCardId(card.id)}
                    >
                      {operationLabel(card.operation)} · {card.currency}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}

          {matrix.length > 0 && (
            <div className='space-y-1.5'>
              <div className='text-xs font-medium text-muted-foreground'>
                选择规格矩阵档位
              </div>
              <div
                className='flex flex-wrap gap-1.5'
                role='group'
                aria-label='规格矩阵档位'
              >
                {matrix.map((entry, idx) => {
                  const selected = idx === activeMatrixIndex
                  return (
                    <Button
                      key={idx}
                      type='button'
                      size='sm'
                      variant={selected ? 'default' : 'outline'}
                      aria-pressed={selected}
                      onClick={() =>
                        setMatrixIndexByCard((prev) => ({
                          ...prev,
                          [activeCard.id]: idx,
                        }))
                      }
                    >
                      {formatMatrixMatchLabel(entry.match)}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}

          {applicableModifiers.length > 0 && (
            <div className='space-y-1.5'>
              <div className='text-xs font-medium text-muted-foreground'>
                峰谷时段切换
              </div>
              <div
                className='flex flex-wrap gap-1.5'
                role='group'
                aria-label='峰谷时段切换'
              >
                <Button
                  type='button'
                  size='sm'
                  variant={activeModifier === null ? 'default' : 'outline'}
                  aria-pressed={activeModifier === null}
                  onClick={() => setSelectedModifierId('PEAK')}
                >
                  标准价（高峰）
                </Button>
                {applicableModifiers.map((mod) => {
                  const selected = activeModifier?.id === mod.id
                  return (
                    <Button
                      key={mod.id}
                      type='button'
                      size='sm'
                      variant={selected ? 'default' : 'outline'}
                      aria-pressed={selected}
                      onClick={() => setSelectedModifierId(mod.id)}
                      className='gap-1.5'
                    >
                      {mod.active_now && <Sparkles className='size-3.5' />}
                      <span>
                        {mod.name} · {formatModifierMultiplier(mod)}
                      </span>
                      {mod.active_now && (
                        <Badge
                          variant={selected ? 'secondary' : 'outline'}
                          className='h-4 px-1 text-[10px]'
                        >
                          当前生效
                        </Badge>
                      )}
                    </Button>
                  )
                })}
              </div>
            </div>
          )}

          <div className='grid gap-3 sm:grid-cols-2'>
            {inputDimensions.map((dim) => {
              const q =
                dim !== 'reasoning_tokens'
                  ? activeQuantizers[dim as Dimension]
                  : undefined
              const qHint = formatQuantizer(q, dim)
              return (
                <div className='grid gap-1.5' key={dim}>
                  <Label
                    htmlFor={`est-${dim}`}
                    className='flex items-center justify-between gap-1'
                  >
                    <span>{dimensionLabel(dim)}</span>
                    {qHint && (
                      <span className='font-mono text-[11px] font-normal text-muted-foreground'>
                        {qHint}
                      </span>
                    )}
                  </Label>
                  <Input
                    id={`est-${dim}`}
                    inputMode={
                      isDecimalUsageDimension(dim) ? 'decimal' : 'numeric'
                    }
                    value={effectiveUsage[dim] ?? '0'}
                    onChange={(event) =>
                      setQuantities((prev) => ({
                        ...prev,
                        [dim]: event.target.value,
                      }))
                    }
                  />
                </div>
              )
            })}
          </div>

          {(hasTextPreset || hasVideoPreset || hasImagePreset) && (
            <div className='flex flex-wrap items-center gap-1.5 text-xs'>
              <span className='text-muted-foreground'>快捷填充：</span>
              {hasTextPreset && (
                <>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-xs'
                    onClick={() =>
                      setQuantities((prev) => ({
                        ...prev,
                        input_tokens: '10000',
                        output_tokens: '2000',
                      }))
                    }
                  >
                    10K / 2K
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-xs'
                    onClick={() =>
                      setQuantities((prev) => ({
                        ...prev,
                        input_tokens: '100000',
                        output_tokens: '20000',
                      }))
                    }
                  >
                    100K / 20K
                  </Button>
                  <Button
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-xs'
                    onClick={() =>
                      setQuantities((prev) => ({
                        ...prev,
                        input_tokens: '200000',
                        output_tokens: '40000',
                      }))
                    }
                  >
                    200K / 40K
                  </Button>
                </>
              )}
              {hasVideoPreset &&
                ['3', '5', '10', '30'].map((sec) => (
                  <Button
                    key={sec}
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-xs'
                    onClick={() =>
                      setQuantities((prev) => ({
                        ...prev,
                        video_seconds: sec,
                      }))
                    }
                  >
                    {sec} 秒
                  </Button>
                ))}
              {hasImagePreset &&
                ['1', '4', '10'].map((count) => (
                  <Button
                    key={count}
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-7 px-2 text-xs'
                    onClick={() =>
                      setQuantities((prev) => ({
                        ...prev,
                        images: count,
                      }))
                    }
                  >
                    {count} 张
                  </Button>
                ))}
            </div>
          )}

          <div className='space-y-2.5 rounded-lg border bg-muted/30 p-4'>
            <div className='flex flex-wrap items-baseline justify-between gap-2'>
              <div className='space-y-0.5'>
                <div className='text-xs text-muted-foreground'>
                  预估费用（{currencyBadgeLabel(estimate.currency, currencies)}
                  ）
                </div>
                {estimate.currency !== orgCurrency && (
                  <div className='text-[11px] text-muted-foreground'>
                    按价卡原生币种计算，实际扣费将折算为 {orgCurrency}
                  </div>
                )}
              </div>
              <div className='text-right'>
                <output
                  data-testid='cost-estimate-total'
                  className={
                    estimate.formulaUnavailableReason
                      ? 'block text-sm font-medium text-muted-foreground'
                      : 'block font-mono text-2xl font-semibold'
                  }
                >
                  {estimate.formattedTotal}
                </output>
                {estimate.formattedSavings && (
                  <div className='flex items-center justify-end gap-1.5 text-xs'>
                    <span className='font-mono text-muted-foreground line-through'>
                      {estimate.formattedPreModifier}
                    </span>
                    <Badge className='h-4 bg-emerald-600 px-1.5 text-[10px] text-white hover:bg-emerald-600'>
                      省 {estimate.formattedSavings}
                    </Badge>
                  </div>
                )}
              </div>
            </div>

            {estimate.formulaUnavailableReason && (
              <p className='text-xs text-muted-foreground'>
                {estimate.formulaUnavailableReason}
              </p>
            )}

            {(estimate.matchedCliffMinDriver !== null ||
              estimate.clampedBy !== null) && (
              <div className='flex flex-wrap gap-1.5'>
                {estimate.matchedCliffMinDriver !== null && (
                  <Badge variant='secondary' className='font-mono text-[11px]'>
                    命中阶梯档位：≥{' '}
                    {BigInt(estimate.matchedCliffMinDriver).toLocaleString(
                      'zh-CN'
                    )}
                  </Badge>
                )}
                {estimate.clampedBy === 'MIN_CHARGE' && (
                  <Badge variant='outline' className='text-[11px]'>
                    已触发单笔保底计费
                  </Badge>
                )}
                {estimate.clampedBy === 'MAX_CHARGE' && (
                  <Badge variant='outline' className='text-[11px]'>
                    已触达单笔封顶计费
                  </Badge>
                )}
              </div>
            )}

            {estimate.breakdown.length > 0 && (
              <div className='space-y-1 border-t pt-2 text-xs'>
                {estimate.breakdown.map((item) => (
                  <div
                    key={item.dimension}
                    className='flex flex-wrap items-baseline justify-between gap-2'
                  >
                    <span className='text-muted-foreground'>
                      {item.label}（
                      {item.quantizedQuantity !== item.rawQuantity
                        ? `${item.rawQuantity} → 量化 ${item.quantizedQuantity}`
                        : item.rawQuantity}
                      ）
                    </span>
                    <span className='font-mono'>{item.formatted}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  )
}
