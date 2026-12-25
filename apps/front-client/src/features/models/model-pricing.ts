import { type Dimension } from '@gateway/ai/values'
import {
  currencyDecimalsFor,
  formatPerMillionRate,
  formatPerUnitRate,
  parseRatePerMillionNumber,
  toCurrencyMap,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  compareRational,
  formatDecimalRational,
  formatRational,
  multiplyRational,
  parseRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  reduceRational,
  UNIT_RATIONAL,
  type CurrencyDecimalsMap,
  type ExactRational,
  type ModifierLayer,
  type Rational,
  type SettlementCurrency,
} from '@gateway/kernel'
import {
  type MarketplaceModel,
  type MarketplaceModelPricing,
  type PublicRateCardView,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import {
  formatAtomRationalRate,
  isPerMillionDimension,
} from './model-pricing-format'

const operationSortOrder: readonly string[] = [
  '*',
  'chat',
  'responses',
  'messages',
  'gemini',
  'completions',
  'images',
  'image_edits',
  'videos',
  'speech',
  'transcription',
  'translation',
  'music',
  'embeddings',
  'rerank',
  'moderations',
  'files',
  'batches',
]

export function isDiscountModifier(
  mod: Pick<
    PublicTimeWindowModifierView,
    'kind' | 'multiplier_numerator' | 'multiplier_denominator'
  >
): boolean {
  if (mod.kind === 'EXACT_RATE_CARD') return true
  if (!mod.multiplier_numerator || !mod.multiplier_denominator) return false
  try {
    return BigInt(mod.multiplier_numerator) < BigInt(mod.multiplier_denominator)
  } catch {
    return false
  }
}

export function getActiveTimeWindowModifiers(
  model: Pick<MarketplaceModel, 'pricing'>
): PublicTimeWindowModifierView[] {
  return (model.pricing?.time_window_modifiers ?? []).filter(
    (mod) => mod.active_now
  )
}

export function modifierAppliesToCard(
  mod: PublicTimeWindowModifierView,
  card: Pick<PublicRateCardView, 'operation' | 'currency'>
): boolean {
  if (
    mod.match.operation &&
    mod.match.operation !== '*' &&
    card.operation !== '*' &&
    mod.match.operation !== card.operation
  ) {
    return false
  }
  if (mod.match.currency && mod.match.currency !== card.currency) {
    return false
  }
  return true
}

function combineLayerMultiplier(
  mods: readonly PublicTimeWindowModifierView[],
  layer: ModifierLayer
): ExactRational {
  const layerMods = mods.filter((mod) => mod.layer === layer)
  let bestExclusive: { priority: number; factor: ExactRational } | null = null
  for (const mod of layerMods) {
    if (mod.stacking !== 'EXCLUSIVE') continue
    const factor = parseRational({
      numerator: mod.multiplier_numerator!,
      denominator: mod.multiplier_denominator!,
    })
    if (!bestExclusive || mod.priority < bestExclusive.priority) {
      bestExclusive = { priority: mod.priority, factor }
    }
  }
  if (bestExclusive) return bestExclusive.factor

  let bestCustomer: ExactRational | null = null
  let total = UNIT_RATIONAL
  for (const mod of layerMods) {
    const factor = parseRational({
      numerator: mod.multiplier_numerator!,
      denominator: mod.multiplier_denominator!,
    })
    if (mod.stacking === 'BEST_FOR_CUSTOMER') {
      if (!bestCustomer || compareRational(factor, bestCustomer) < 0) {
        bestCustomer = factor
      }
    } else {
      total = multiplyRational(total, factor)
    }
  }
  return bestCustomer ? multiplyRational(total, bestCustomer) : total
}

export function resolveActiveCardMultiplier(
  modifiers: readonly PublicTimeWindowModifierView[] | undefined,
  card: Pick<PublicRateCardView, 'operation' | 'currency'>
): Rational | null {
  if (!modifiers?.length) return null
  const matching = modifiers.filter(
    (mod) =>
      mod.active_now &&
      mod.kind === 'MULTIPLIER' &&
      Boolean(mod.multiplier_numerator && mod.multiplier_denominator) &&
      mod.match.execution_mode !== 'BATCH' &&
      (!mod.match.attrs || Object.keys(mod.match.attrs).length === 0) &&
      modifierAppliesToCard(mod, card)
  )
  if (matching.length === 0) return null
  const combined = multiplyRational(
    combineLayerMultiplier(matching, 'PRODUCT'),
    combineLayerMultiplier(matching, 'COMMERCIAL')
  )
  if (combined.numerator === combined.denominator) return null
  return formatRational(combined)
}

export function sortRateCards(
  cards: readonly PublicRateCardView[],
  orgCurrency: SettlementCurrency
): PublicRateCardView[] {
  const opRank = (op: string) => {
    const idx = operationSortOrder.indexOf(op)
    return idx >= 0 ? idx : operationSortOrder.length
  }
  return [...cards].sort((a, b) => {
    const aMatch = a.currency === orgCurrency ? 0 : 1
    const bMatch = b.currency === orgCurrency ? 0 : 1
    if (aMatch !== bMatch) return aMatch - bMatch
    const opDiff = opRank(a.operation) - opRank(b.operation)
    if (opDiff !== 0) return opDiff
    return a.currency.localeCompare(b.currency)
  })
}

export type SummaryRateItem = {
  key: string
  label: string
  value: string
  numericValue: number | null
}

export type ModelPricingSummary = {
  items: SummaryRateItem[]
  primarySortPrice: number
  displayCurrency: string
  fxApplied: boolean
  isFormula: boolean
  unitLabel?: string
}

function findFirstCardDimensionRate(
  cards: readonly PublicRateCardView[],
  dimension: Dimension,
  orgCurrency: SettlementCurrency
): { rate: Rational; currency: string } | null {
  const sorted = sortRateCards(cards, orgCurrency)
  for (const card of sorted) {
    const direct = card.rates[dimension]
    if (direct) return { rate: direct, currency: card.currency }
    const matrixFirst = card.pricing_spec.matrix?.[0]?.rates[dimension]
    if (matrixFirst) return { rate: matrixFirst, currency: card.currency }
  }
  return null
}

function formatFormulaRateDisplay(
  raw: string | undefined,
  currency: string,
  unitLabel: string,
  currencies?: CurrencyCatalog
): { value: string; numericValue: number | null } | null {
  if (!raw) return null
  const trimmed = raw.trim()
  if (!trimmed) return null
  const numeric = parseRatePerMillionNumber(trimmed)
  if (numeric !== null) {
    const value =
      unitLabel === '1M'
        ? formatPerMillionRate(trimmed, currency, currencies)
        : formatPerUnitRate(trimmed, currency, unitLabel, currencies)
    return { value, numericValue: numeric }
  }
  return { value: trimmed, numericValue: null }
}

export function summarizeModelPricing(
  model: Pick<MarketplaceModel, 'pricing'>,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog
): ModelPricingSummary {
  const pricing = model.pricing
  if (!pricing) {
    return {
      items: [],
      primarySortPrice: Number.POSITIVE_INFINITY,
      displayCurrency: orgCurrency,
      fxApplied: false,
      isFormula: false,
    }
  }
  const cr = pricing.customer_rates
  const displayCurrency =
    cr?.currency ?? pricing.display_currency ?? orgCurrency
  const fxApplied = Boolean(cr?.fx_applied)
  const sortedCards = sortRateCards(pricing.rate_cards, orgCurrency)
  const matchingCurrencyFormulaCard = sortedCards.find(
    (card) =>
      card.currency === displayCurrency && Boolean(card.pricing_spec.formula)
  )
  const fallbackFormulaCard =
    cr?.pricing_mode === 'FORMULA'
      ? sortedCards.find((card) => Boolean(card.pricing_spec.formula))
      : undefined
  const formulaCard = matchingCurrencyFormulaCard ?? fallbackFormulaCard
  const isFormula =
    cr?.pricing_mode === 'FORMULA' ||
    (cr?.pricing_mode !== 'STANDARD' && Boolean(matchingCurrencyFormulaCard))

  if (isFormula) {
    const formulaSpec = formulaCard?.pricing_spec.formula
    const rawUnitLabel =
      cr?.unit_label ?? formulaSpec?.display_summary?.unit_label
    const effectiveUnit = rawUnitLabel?.trim() || '1M'
    const items: SummaryRateItem[] = []
    const inputFormatted = formatFormulaRateDisplay(
      cr?.input ?? formulaSpec?.display_summary?.prompt,
      displayCurrency,
      effectiveUnit,
      currencies
    )
    const outputFormatted = formatFormulaRateDisplay(
      cr?.output ?? formulaSpec?.display_summary?.completion,
      displayCurrency,
      effectiveUnit,
      currencies
    )
    if (inputFormatted) {
      items.push({
        key: 'input',
        label: '输入价格',
        value: inputFormatted.value,
        numericValue: inputFormatted.numericValue,
      })
    }
    if (outputFormatted) {
      items.push({
        key: 'output',
        label: '输出价格',
        value: outputFormatted.value,
        numericValue: outputFormatted.numericValue,
      })
    }
    if (items.length === 0) {
      items.push({
        key: 'formula',
        label: '公式计价',
        value:
          formulaSpec?.mode === 'cost_plus'
            ? '按成本加成实时计费'
            : '按公式实时计费',
        numericValue: null,
      })
    }
    const primarySortPrice =
      items.find((item) => item.key === 'input')?.numericValue ??
      items.find((item) => item.numericValue !== null)?.numericValue ??
      Number.POSITIVE_INFINITY

    return {
      items,
      primarySortPrice,
      displayCurrency,
      fxApplied,
      isFormula: true,
      ...(rawUnitLabel ? { unitLabel: rawUnitLabel } : {}),
    }
  }

  const items: SummaryRateItem[] = []
  const seen = new Set<string>()

  const pushDisplay = (
    key: string,
    label: string,
    raw: string | undefined,
    unit: '1M' | string
  ) => {
    if (raw === undefined || seen.has(key)) return
    seen.add(key)
    items.push({
      key,
      label,
      value:
        unit === '1M'
          ? formatPerMillionRate(raw, displayCurrency, currencies)
          : formatPerUnitRate(raw, displayCurrency, unit, currencies),
      numericValue: parseRatePerMillionNumber(raw),
    })
  }

  if (cr) {
    pushDisplay('input', '输入价格', cr.input, '1M')
    pushDisplay('output', '输出价格', cr.output, '1M')
    pushDisplay('image', '图像单价', cr.image, '张')
    pushDisplay('video_second', '视频单价', cr.video_second, '秒')
    pushDisplay('audio_second', '音频单价', cr.audio_second, '秒')
    pushDisplay('character', '字符单价', cr.character, '1M')
    pushDisplay('request', '请求单价', cr.request, '次')
  }

  const supplemental: { key: string; dim: Dimension; label: string }[] = [
    { key: 'input', dim: 'input_tokens', label: '输入价格' },
    { key: 'output', dim: 'output_tokens', label: '输出价格' },
    { key: 'image', dim: 'images', label: '图像单价' },
    { key: 'video_second', dim: 'video_seconds', label: '视频单价' },
    { key: 'audio_second', dim: 'audio_seconds', label: '音频单价' },
    { key: 'character', dim: 'characters', label: '字符单价' },
    { key: 'request', dim: 'requests', label: '请求单价' },
  ]
  for (const entry of supplemental) {
    if (seen.has(entry.key)) continue
    const found = findFirstCardDimensionRate(
      pricing.rate_cards,
      entry.dim,
      orgCurrency
    )
    if (!found) continue
    seen.add(entry.key)
    const decimals = currencyDecimalsFor(found.currency, currencies)
    const scale = 10n ** BigInt(decimals)
    const unitScale = isPerMillionDimension(entry.dim) ? 1_000_000n : 1n
    const parsed = parseRational(found.rate)
    const reduced = reduceRational(
      parsed.numerator * unitScale,
      parsed.denominator * scale
    )
    items.push({
      key: entry.key,
      label: entry.label,
      value: formatAtomRationalRate(
        found.rate,
        entry.dim,
        found.currency,
        currencies
      ),
      numericValue: parseRatePerMillionNumber(formatDecimalRational(reduced)),
    })
  }

  const primarySortPrice =
    items.find((item) => item.key === 'input')?.numericValue ??
    items.find((item) => item.numericValue !== null)?.numericValue ??
    Number.POSITIVE_INFINITY

  return {
    items,
    primarySortPrice,
    displayCurrency,
    fxApplied,
    isFormula: false,
  }
}

export const getSummaryRateItems = summarizeModelPricing

export function buildDisplayFallbackCard(
  pricing: MarketplaceModelPricing | null,
  currencies?: CurrencyCatalog
): PublicRateCardView | null {
  const cr = pricing?.customer_rates
  if (!cr) return null
  const map = toCurrencyMap(currencies)
  const decimalsMap: CurrencyDecimalsMap = Object.fromEntries(
    Object.entries(map).map(([code, meta]) => [code, meta.decimals])
  )
  const rates: Partial<Record<Dimension, Rational>> = {}
  const setPerMillion = (dim: Dimension, raw: string | undefined) => {
    if (!raw) return
    try {
      rates[dim] = perMillionRateToAtomRational(raw, cr.currency, decimalsMap)
    } catch {
      return
    }
  }
  const setPerUnit = (dim: Dimension, raw: string | undefined) => {
    if (!raw) return
    try {
      rates[dim] = perUnitRateToAtomRational(raw, cr.currency, decimalsMap)
    } catch {
      return
    }
  }
  setPerMillion('input_tokens', cr.input)
  setPerMillion('output_tokens', cr.output)
  setPerMillion('cached_input_tokens', cr.cache_read)
  setPerMillion('cache_write_5m_tokens', cr.cache_write_5m)
  setPerMillion('cache_write_1h_tokens', cr.cache_write_1h)
  setPerUnit('images', cr.image)
  setPerUnit('video_seconds', cr.video_second)
  setPerUnit('audio_seconds', cr.audio_second)
  setPerMillion('characters', cr.character)
  setPerUnit('requests', cr.request)

  let reasoningRate: Rational | undefined
  if (cr.reasoning) {
    try {
      reasoningRate = perMillionRateToAtomRational(
        cr.reasoning,
        cr.currency,
        decimalsMap
      )
    } catch {
      reasoningRate = undefined
    }
  }

  return {
    id: 'display-fallback',
    operation: cr.operation || '*',
    currency: cr.currency,
    basis: cr.basis || 'PROVIDER_USAGE',
    rates,
    ceilings: {},
    pricing_spec: reasoningRate ? { reasoning_rate: reasoningRate } : {},
    version: 1,
    effective_from: '',
  }
}
