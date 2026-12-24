import { type Dimension, type Usage } from '@gateway/ai/values'
import {
  addRational,
  ceilRational,
  compareRational,
  compileFormulaSpec,
  computeCliffDriverSum,
  evaluateCompiledFormula,
  formatDecimalRational,
  multiplyRational,
  parseDecimalToRational,
  parseRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  quantizeQuantity,
  reduceRational,
  scaleMajorRationalToAtoms,
  UNIT_RATIONAL,
  ZERO_RATIONAL,
  type CliffRule,
  type CurrencyDecimalsMap,
  type ExactRational,
  type MatrixEntry,
  type ProgressiveBand,
  type Quantizer,
  type Rational,
  type SettlementCurrency,
} from '@gateway/kernel'
import {
  type MarketplaceDisplayRates,
  type PublicRateCardView,
} from '@/api/marketplace'
import {
  formatCurrencyAtoms,
  toCurrencyMap,
  type CurrencyCatalog,
} from '@/lib/money'
import { dimensionLabel, isDecimalUsageDimension } from './model-pricing-format'

export type RateUsageInputs = Partial<
  Record<Dimension | 'reasoning_tokens', string>
>

const preferredDimensionOrder: readonly (Dimension | 'reasoning_tokens')[] = [
  'input_tokens',
  'cached_input_tokens',
  'cache_write_5m_tokens',
  'cache_write_1h_tokens',
  'cache_write_tokens',
  'cache_write_12h_tokens',
  'output_tokens',
  'reasoning_tokens',
  'image_input_tokens',
  'image_output_tokens',
  'audio_input_tokens',
  'audio_output_tokens',
  'video_input_tokens',
  'images',
  'video_seconds',
  'audio_seconds',
  'video_ms',
  'audio_ms',
  'music_ms',
  'characters',
  'requests',
  'pages',
  'search_units',
  'web_search_calls',
  'code_interpreter_sessions',
  'file_search_calls',
]

export function getRateCardInputDimensions(
  card: PublicRateCardView,
  matrixIndex: number | null
): (Dimension | 'reasoning_tokens')[] {
  const present = new Set<Dimension | 'reasoning_tokens'>()
  const addRates = (rates?: Partial<Record<Dimension, Rational>>) => {
    if (!rates) return
    for (const dim of Object.keys(rates)) present.add(dim as Dimension)
  }

  addRates(card.rates)
  if (card.pricing_spec.reasoning_rate) present.add('reasoning_tokens')
  if (card.pricing_spec.progressive) {
    for (const dim of Object.keys(card.pricing_spec.progressive)) {
      present.add(dim as Dimension)
    }
  }
  if (card.pricing_spec.cliff) {
    for (const dim of card.pricing_spec.cliff.driver) present.add(dim)
    for (const tier of card.pricing_spec.cliff.tiers) {
      addRates(tier.rates)
      if (tier.reasoning_rate) present.add('reasoning_tokens')
    }
  }
  const matrixEntry: MatrixEntry | undefined =
    matrixIndex !== null ? card.pricing_spec.matrix?.[matrixIndex] : undefined
  if (matrixEntry) {
    addRates(matrixEntry.rates)
    if (matrixEntry.reasoning_rate) present.add('reasoning_tokens')
  }
  if (card.pricing_spec.formula) {
    try {
      const compiled = compileFormulaSpec(card.pricing_spec.formula, 'CUSTOMER')
      for (const dim of compiled.expr.referencedDimensions) {
        present.add(dim as Dimension)
      }
    } catch {
      present.add('input_tokens')
      present.add('output_tokens')
    }
  }
  if (card.basis === 'REQUEST_COMPLETION') present.add('requests')
  if (card.basis === 'INPUT_CHARACTERS') present.add('characters')

  const ordered = preferredDimensionOrder.filter((dim) => present.has(dim))
  for (const dim of present) {
    if (!ordered.includes(dim)) ordered.push(dim)
  }
  return ordered
}

export function defaultUsageForDimension(
  dimension: Dimension | 'reasoning_tokens',
  quantizer?: Quantizer
): string {
  if (quantizer?.min_units) return quantizer.min_units
  switch (dimension) {
    case 'input_tokens':
      return '100000'
    case 'output_tokens':
      return '20000'
    case 'images':
      return '1'
    case 'video_seconds':
      return '5'
    case 'audio_seconds':
      return '60'
    case 'audio_ms':
    case 'video_ms':
    case 'music_ms':
      return '10000'
    case 'characters':
      return '10000'
    case 'requests':
    case 'pages':
    case 'search_units':
    case 'web_search_calls':
    case 'code_interpreter_sessions':
    case 'file_search_calls':
      return '1'
    default:
      return '0'
  }
}

export function deriveCardFxAtomRatio(
  card: PublicRateCardView,
  customerRates: MarketplaceDisplayRates | null,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog
): ExactRational | null {
  if (card.currency === orgCurrency) return null
  if (!customerRates || !customerRates.fx_applied) return null
  if (
    customerRates.currency !== orgCurrency ||
    customerRates.source_currency !== card.currency
  ) {
    return null
  }
  const map = toCurrencyMap(currencies)
  const decimalsMap: CurrencyDecimalsMap = Object.fromEntries(
    Object.entries(map).map(([code, meta]) => [code, meta.decimals])
  )
  const firstMatrix = card.pricing_spec.matrix?.[0]
  const probes: {
    display: string | undefined
    cardRate: Rational | undefined
    perMillion: boolean
  }[] = [
    {
      display: customerRates.input,
      cardRate: card.rates.input_tokens,
      perMillion: true,
    },
    {
      display: customerRates.output,
      cardRate: card.rates.output_tokens,
      perMillion: true,
    },
    {
      display: customerRates.image,
      cardRate: card.rates.images ?? firstMatrix?.rates.images,
      perMillion: false,
    },
    {
      display: customerRates.video_second,
      cardRate: card.rates.video_seconds ?? firstMatrix?.rates.video_seconds,
      perMillion: false,
    },
    {
      display: customerRates.audio_second,
      cardRate: card.rates.audio_seconds ?? firstMatrix?.rates.audio_seconds,
      perMillion: false,
    },
    {
      display: customerRates.character,
      cardRate: card.rates.characters,
      perMillion: true,
    },
    {
      display: customerRates.request,
      cardRate: card.rates.requests,
      perMillion: false,
    },
  ]

  for (const probe of probes) {
    if (!probe.display || !probe.cardRate) continue
    try {
      const source = parseRational(probe.cardRate)
      if (source.numerator <= 0n) continue
      const targetRational = probe.perMillion
        ? perMillionRateToAtomRational(probe.display, orgCurrency, decimalsMap)
        : perUnitRateToAtomRational(probe.display, orgCurrency, decimalsMap)
      const target = parseRational(targetRational)
      if (target.numerator <= 0n) continue
      return reduceRational(
        target.numerator * source.denominator,
        target.denominator * source.numerator
      )
    } catch {
      continue
    }
  }
  return null
}

function parseUsageQuantity(
  raw: string | undefined,
  dimension: string
): ExactRational {
  if (!raw) return ZERO_RATIONAL
  const trimmed = raw.trim()
  if (!trimmed) return ZERO_RATIONAL
  try {
    if (isDecimalUsageDimension(dimension)) {
      if (!/^(0|[1-9][0-9]*)(?:\.[0-9]{1,18})?$/.test(trimmed)) {
        return ZERO_RATIONAL
      }
      return parseDecimalToRational(trimmed)
    }
    if (!/^(0|[1-9][0-9]*)$/.test(trimmed)) return ZERO_RATIONAL
    return { numerator: BigInt(trimmed), denominator: 1n }
  } catch {
    return ZERO_RATIONAL
  }
}

function evaluateProgressiveBands(
  quantity: ExactRational,
  bands: readonly ProgressiveBand[]
): ExactRational {
  let prev = ZERO_RATIONAL
  let total = ZERO_RATIONAL
  for (const band of bands) {
    const rate = parseRational(band.rate)
    if (band.up_to === null) {
      const span = reduceRational(
        quantity.numerator * prev.denominator -
          prev.numerator * quantity.denominator,
        quantity.denominator * prev.denominator
      )
      if (span.numerator > 0n) {
        total = addRational(total, multiplyRational(span, rate))
      }
      break
    }
    const upTo = parseDecimalToRational(band.up_to)
    const cmp = compareRational(quantity, upTo)
    const upper = cmp <= 0 ? quantity : upTo
    const span = reduceRational(
      upper.numerator * prev.denominator - prev.numerator * upper.denominator,
      upper.denominator * prev.denominator
    )
    if (span.numerator > 0n) {
      total = addRational(total, multiplyRational(span, rate))
    }
    if (cmp <= 0) break
    prev = upTo
  }
  return total
}

export type CostBreakdownItem = {
  dimension: string
  label: string
  rawQuantity: string
  quantizedQuantity: string
  atoms: bigint
  formatted: string
}

export type CostEstimateResult = {
  currency: string
  fxConverted: boolean
  totalAtoms: bigint
  preModifierAtoms: bigint
  formattedTotal: string
  formattedPreModifier: string
  savingsAtoms: bigint
  formattedSavings: string | null
  matchedCliffTierIndex: number | null
  matchedCliffMinDriver: string | null
  clampedBy: 'MIN_CHARGE' | 'MAX_CHARGE' | null
  formulaUnavailableReason?: string | null
  breakdown: CostBreakdownItem[]
}

function buildDecimalsMap(currencies?: CurrencyCatalog): CurrencyDecimalsMap {
  const map = toCurrencyMap(currencies)
  return Object.fromEntries(
    Object.entries(map).map(([code, meta]) => [code, meta.decimals])
  )
}

function estimateFormulaCardCost(input: {
  card: PublicRateCardView
  usage: RateUsageInputs
  multiplier: ExactRational
  fx: ExactRational | null
  currency: string
  fxConverted: boolean
  minAtoms: bigint | null
  maxAtoms: bigint | null
  currencies?: CurrencyCatalog
}): CostEstimateResult {
  const { card, usage, multiplier, fx, currency, fxConverted, currencies } =
    input
  const formula = card.pricing_spec.formula!
  const makeUnavailable = (reason: string): CostEstimateResult => ({
    currency,
    fxConverted,
    totalAtoms: 0n,
    preModifierAtoms: 0n,
    formattedTotal: '按实际结算核算',
    formattedPreModifier: '按实际结算核算',
    savingsAtoms: 0n,
    formattedSavings: null,
    matchedCliffTierIndex: null,
    matchedCliffMinDriver: null,
    clampedBy: null,
    formulaUnavailableReason: reason,
    breakdown: [],
  })

  try {
    const compiled = compileFormulaSpec(formula, 'CUSTOMER')
    if (compiled.expr.usesSupplierCost || formula.mode === 'cost_plus') {
      return makeUnavailable(
        '该价卡采用成本加成动态公式，实际费用按上游实时成本核算，暂不支持前端离线估算。'
      )
    }
    const usageRecord: Usage = {}
    for (const rawDim of compiled.expr.referencedDimensions) {
      const dim = rawDim as Dimension
      const qty = parseUsageQuantity(usage[dim], dim)
      usageRecord[dim] = formatDecimalRational(qty)
    }
    const evaluated = evaluateCompiledFormula(
      compiled.expr,
      { usage: usageRecord },
      true
    )
    const decimalsMap = buildDecimalsMap(currencies)
    const baseAtomsRational = scaleMajorRationalToAtoms(
      evaluated.totalMajor,
      card.currency,
      undefined,
      decimalsMap
    )
    const displayRational = fx
      ? multiplyRational(baseAtomsRational, fx)
      : baseAtomsRational
    const preModifierAtoms = ceilRational(displayRational)
    let totalAtoms = ceilRational(multiplyRational(displayRational, multiplier))
    let clampedBy: 'MIN_CHARGE' | 'MAX_CHARGE' | null = null
    if (
      input.minAtoms !== null &&
      totalAtoms > 0n &&
      totalAtoms < input.minAtoms
    ) {
      totalAtoms = input.minAtoms
      clampedBy = 'MIN_CHARGE'
    }
    if (input.maxAtoms !== null && totalAtoms > input.maxAtoms) {
      totalAtoms = input.maxAtoms
      clampedBy = 'MAX_CHARGE'
    }
    const savingsAtoms =
      preModifierAtoms > totalAtoms ? preModifierAtoms - totalAtoms : 0n
    const breakdown: CostBreakdownItem[] = evaluated.terms
      .filter((term) => term.value.numerator > 0n)
      .map((term) => {
        const termAtomsRaw = scaleMajorRationalToAtoms(
          term.value,
          card.currency,
          undefined,
          decimalsMap
        )
        const scaled = fx ? multiplyRational(termAtomsRaw, fx) : termAtomsRaw
        const atoms = ceilRational(multiplyRational(scaled, multiplier))
        return {
          dimension: term.name,
          label: term.name,
          rawQuantity: '公式分项',
          quantizedQuantity: '公式分项',
          atoms,
          formatted: formatCurrencyAtoms(atoms, currency, {
            catalog: currencies,
          }),
        }
      })

    return {
      currency,
      fxConverted,
      totalAtoms,
      preModifierAtoms,
      formattedTotal: formatCurrencyAtoms(totalAtoms, currency, {
        catalog: currencies,
      }),
      formattedPreModifier: formatCurrencyAtoms(preModifierAtoms, currency, {
        catalog: currencies,
      }),
      savingsAtoms,
      formattedSavings:
        savingsAtoms > 0n
          ? formatCurrencyAtoms(savingsAtoms, currency, { catalog: currencies })
          : null,
      matchedCliffTierIndex: null,
      matchedCliffMinDriver: null,
      clampedBy,
      formulaUnavailableReason: null,
      breakdown,
    }
  } catch {
    return makeUnavailable(
      '该计费公式依赖运行时请求或响应指标，暂不支持前端离线估算，实际费用以结算账单为准。'
    )
  }
}

export function estimateRateCardCost(input: {
  card: PublicRateCardView
  usage: RateUsageInputs
  matrixIndex?: number | null
  multiplier?: Rational | null
  fxAtomRatio?: ExactRational | null
  outputCurrency?: string
  currencies?: CurrencyCatalog
}): CostEstimateResult {
  const { card, usage, currencies } = input
  const matrixEntry =
    input.matrixIndex !== null && input.matrixIndex !== undefined
      ? card.pricing_spec.matrix?.[input.matrixIndex]
      : undefined
  const baseRates: Partial<Record<Dimension, Rational>> = matrixEntry
    ? { ...card.rates, ...matrixEntry.rates }
    : card.rates
  const quantizers: Partial<Record<Dimension, Quantizer>> = {
    ...(card.pricing_spec.quantizers ?? {}),
    ...(matrixEntry?.quantizers ?? {}),
  }
  const baseReasoningRate =
    matrixEntry?.reasoning_rate ?? card.pricing_spec.reasoning_rate
  const minChargeRaw =
    matrixEntry?.min_charge_atoms ?? card.pricing_spec.min_charge_atoms
  const maxChargeRaw =
    matrixEntry?.max_charge_atoms ?? card.pricing_spec.max_charge_atoms

  let matchedCliffTierIndex: number | null = null
  let matchedCliffMinDriver: string | null = null
  let matchedCliffTier: CliffRule['tiers'][number] | null = null
  let activeRates = baseRates
  let activeReasoningRate = baseReasoningRate

  if (card.pricing_spec.cliff) {
    const driver = card.pricing_spec.cliff.driver
    const hasAggregateCacheWrite = driver.includes('cache_write_tokens')
    const parseDriverFloor = (dim: Dimension): bigint | undefined => {
      const raw = usage[dim]?.trim()
      if (!raw) return undefined
      const qty = parseUsageQuantity(raw, dim)
      return qty.numerator / qty.denominator
    }
    const cliffUsage: Usage = {}
    for (const dim of driver) {
      if (
        hasAggregateCacheWrite &&
        (dim === 'cache_write_tokens' ||
          dim === 'cache_write_5m_tokens' ||
          dim === 'cache_write_1h_tokens')
      ) {
        continue
      }
      const val = parseDriverFloor(dim)
      if (val !== undefined) cliffUsage[dim] = val.toString()
    }
    if (hasAggregateCacheWrite) {
      const cwTotal = parseDriverFloor('cache_write_tokens')
      const cw5m = parseDriverFloor('cache_write_5m_tokens')
      const cw1h = parseDriverFloor('cache_write_1h_tokens')
      if (
        cwTotal !== undefined &&
        (cwTotal > 0n || ((cw5m ?? 0n) === 0n && (cw1h ?? 0n) === 0n))
      ) {
        cliffUsage.cache_write_tokens = cwTotal.toString()
      } else if (cw5m !== undefined || cw1h !== undefined) {
        cliffUsage.cache_write_5m_tokens = (cw5m ?? 0n).toString()
        cliffUsage.cache_write_1h_tokens = (cw1h ?? 0n).toString()
      }
    }
    const driverSum = computeCliffDriverSum(
      cliffUsage,
      driver,
      hasAggregateCacheWrite
    )
    const tiers = card.pricing_spec.cliff.tiers
    let matchedIdx = 0
    for (let i = 0; i < tiers.length; i++) {
      if (driverSum >= BigInt(tiers[i]!.min_driver)) matchedIdx = i
      else break
    }
    const tier = tiers[matchedIdx]
    if (tier) {
      matchedCliffTierIndex = matchedIdx
      matchedCliffMinDriver = tier.min_driver
      matchedCliffTier = tier
      activeRates = { ...baseRates, ...tier.rates }
      activeReasoningRate = tier.reasoning_rate ?? baseReasoningRate
    }
  }

  const fx = input.fxAtomRatio ?? null
  const currency =
    fx && input.outputCurrency ? input.outputCurrency : card.currency
  const modMultiplier = input.multiplier
    ? parseRational(input.multiplier)
    : UNIT_RATIONAL

  const scaleToDisplay = (r: ExactRational) =>
    fx ? multiplyRational(r, fx) : r
  const scaleBound = (raw: string | undefined): bigint | null => {
    if (!raw) return null
    const base = BigInt(raw)
    if (!fx) return base
    return ceilRational(
      multiplyRational({ numerator: base, denominator: 1n }, fx)
    )
  }
  const minAtoms = scaleBound(minChargeRaw)
  const maxAtoms = scaleBound(maxChargeRaw)

  if (card.pricing_spec.formula) {
    return estimateFormulaCardCost({
      card,
      usage,
      multiplier: modMultiplier,
      fx,
      currency,
      fxConverted: Boolean(fx && input.outputCurrency),
      minAtoms,
      maxAtoms,
      currencies,
    })
  }

  let totalRational = ZERO_RATIONAL
  const breakdown: CostBreakdownItem[] = []
  let reasoningHandled = false

  const dims = getRateCardInputDimensions(card, input.matrixIndex ?? null)
  for (const dim of dims) {
    const rawQty = parseUsageQuantity(usage[dim], dim)
    if (rawQty.numerator === 0n) continue

    if (dim === 'reasoning_tokens') {
      if (reasoningHandled || !activeReasoningRate) continue
      const rate = parseRational(activeReasoningRate)
      if (rate.numerator === 0n) continue
      const dimCost = scaleToDisplay(multiplyRational(rawQty, rate))
      totalRational = addRational(totalRational, dimCost)
      const atoms = ceilRational(multiplyRational(dimCost, modMultiplier))
      breakdown.push({
        dimension: dim,
        label: dimensionLabel(dim),
        rawQuantity: formatDecimalRational(rawQty),
        quantizedQuantity: formatDecimalRational(rawQty),
        atoms,
        formatted: formatCurrencyAtoms(atoms, currency, {
          catalog: currencies,
        }),
      })
      continue
    }

    const q = quantizers[dim]
    const quantized = q
      ? quantizeQuantity(
          rawQty,
          q.min_units ? parseDecimalToRational(q.min_units) : null,
          q.step ? parseDecimalToRational(q.step) : null
        )
      : rawQty

    if (dim === 'output_tokens' && activeReasoningRate !== undefined) {
      const reasoningQty = parseUsageQuantity(
        usage.reasoning_tokens,
        'reasoning_tokens'
      )
      if (reasoningQty.numerator > 0n) {
        reasoningHandled = true
        const parsedReasoningRate = parseRational(activeReasoningRate)
        if (parsedReasoningRate.numerator > 0n) {
          const reasoningCost = scaleToDisplay(
            multiplyRational(reasoningQty, parsedReasoningRate)
          )
          totalRational = addRational(totalRational, reasoningCost)
          const reasoningAtoms = ceilRational(
            multiplyRational(reasoningCost, modMultiplier)
          )
          breakdown.push({
            dimension: 'reasoning_tokens',
            label: dimensionLabel('reasoning_tokens'),
            rawQuantity: formatDecimalRational(reasoningQty),
            quantizedQuantity: formatDecimalRational(reasoningQty),
            atoms: reasoningAtoms,
            formatted: formatCurrencyAtoms(reasoningAtoms, currency, {
              catalog: currencies,
            }),
          })
        }

        const nonReasoningRawNum =
          rawQty.numerator * reasoningQty.denominator -
          reasoningQty.numerator * rawQty.denominator
        const nonReasoningRawQty =
          nonReasoningRawNum > 0n
            ? reduceRational(
                nonReasoningRawNum,
                rawQty.denominator * reasoningQty.denominator
              )
            : ZERO_RATIONAL
        const nonReasoningNum =
          quantized.numerator * reasoningQty.denominator -
          reasoningQty.numerator * quantized.denominator
        const nonReasoningQty =
          nonReasoningNum > 0n
            ? reduceRational(
                nonReasoningNum,
                quantized.denominator * reasoningQty.denominator
              )
            : ZERO_RATIONAL

        if (nonReasoningQty.numerator > 0n) {
          const progBands = card.pricing_spec.progressive?.[dim]
          let outCost: ExactRational | null = null
          if (progBands && !matchedCliffTier?.rates[dim]) {
            outCost = scaleToDisplay(
              evaluateProgressiveBands(nonReasoningQty, progBands)
            )
          } else {
            const rawRate = activeRates[dim]
            if (rawRate) {
              const parsedRate = parseRational(rawRate)
              if (parsedRate.numerator > 0n) {
                outCost = scaleToDisplay(
                  multiplyRational(nonReasoningQty, parsedRate)
                )
              }
            }
          }
          if (outCost && outCost.numerator > 0n) {
            totalRational = addRational(totalRational, outCost)
            const outAtoms = ceilRational(
              multiplyRational(outCost, modMultiplier)
            )
            breakdown.push({
              dimension: dim,
              label: dimensionLabel(dim),
              rawQuantity: formatDecimalRational(nonReasoningRawQty),
              quantizedQuantity: formatDecimalRational(nonReasoningQty),
              atoms: outAtoms,
              formatted: formatCurrencyAtoms(outAtoms, currency, {
                catalog: currencies,
              }),
            })
          }
        }
        continue
      }
    }

    const progBands = card.pricing_spec.progressive?.[dim]
    let dimCost: ExactRational
    if (progBands && !matchedCliffTier?.rates[dim]) {
      dimCost = scaleToDisplay(evaluateProgressiveBands(quantized, progBands))
    } else {
      const rawRate = activeRates[dim]
      if (!rawRate) continue
      const parsedRate = parseRational(rawRate)
      if (parsedRate.numerator === 0n) continue
      dimCost = scaleToDisplay(multiplyRational(quantized, parsedRate))
    }

    totalRational = addRational(totalRational, dimCost)
    const atoms = ceilRational(multiplyRational(dimCost, modMultiplier))
    breakdown.push({
      dimension: dim,
      label: dimensionLabel(dim),
      rawQuantity: formatDecimalRational(rawQty),
      quantizedQuantity: formatDecimalRational(quantized),
      atoms,
      formatted: formatCurrencyAtoms(atoms, currency, { catalog: currencies }),
    })
  }

  const preModifierAtoms = ceilRational(totalRational)
  const rawAfterModifier = ceilRational(
    multiplyRational(totalRational, modMultiplier)
  )

  let totalAtoms = rawAfterModifier
  let clampedBy: 'MIN_CHARGE' | 'MAX_CHARGE' | null = null
  if (minAtoms !== null && totalAtoms > 0n && totalAtoms < minAtoms) {
    totalAtoms = minAtoms
    clampedBy = 'MIN_CHARGE'
  }
  if (maxAtoms !== null && totalAtoms > maxAtoms) {
    totalAtoms = maxAtoms
    clampedBy = 'MAX_CHARGE'
  }

  const savingsAtoms =
    preModifierAtoms > totalAtoms ? preModifierAtoms - totalAtoms : 0n

  return {
    currency,
    fxConverted: Boolean(fx && input.outputCurrency),
    totalAtoms,
    preModifierAtoms,
    formattedTotal: formatCurrencyAtoms(totalAtoms, currency, {
      catalog: currencies,
    }),
    formattedPreModifier: formatCurrencyAtoms(preModifierAtoms, currency, {
      catalog: currencies,
    }),
    savingsAtoms,
    formattedSavings:
      savingsAtoms > 0n
        ? formatCurrencyAtoms(savingsAtoms, currency, { catalog: currencies })
        : null,
    matchedCliffTierIndex,
    matchedCliffMinDriver,
    clampedBy,
    breakdown,
  }
}
