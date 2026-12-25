import { operations, type AttrValue, type Operation } from '@gateway/ai/values'
import {
  currencyDecimalsFor,
  formatCurrencyAtoms,
  type CurrencyCatalog,
} from '@gateway/console-ui/lib/money'
import {
  ceilRational,
  compileSnapshot,
  evaluateCompiledSnapshotInternal,
  formatRational,
  multiplyRational,
  parseRational,
  UNIT_RATIONAL,
  type ExactRational,
  type ExecutionMode,
  type MatrixEntry,
  type PricingSnapshot,
  type RateCard,
  type Rational,
} from '@gateway/kernel'
import { type PublicRateCardView } from '@/api/marketplace'
import { dimensionLabel } from './model-pricing-format'
import { deriveCardFxAtomRatio } from './model-pricing-fx'
import {
  sanitizeUsageForKernel,
  type RateUsageInputs,
} from './model-pricing-inputs'

export { deriveCardFxAtomRatio }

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

export type RateCardEstimateInput = {
  card: PublicRateCardView
  usage: RateUsageInputs
  matrixIndex?: number | null
  multiplier?: Rational | null
  fxAtomRatio?: ExactRational | null
  outputCurrency?: string
  currencies?: CurrencyCatalog
  modelPublicId?: string
  serviceTier?: string
  executionMode?: ExecutionMode
  attrs?: Record<string, AttrValue>
  inputCharacters?: string
  estimatedInputTokens?: number
  outputBound?: number
  requestMetrics?: Readonly<Record<string, string>>
  customMetrics?: Readonly<Record<string, string>>
}

const validOperations = new Set<string>(operations)
const DETERMINISTIC_RATED_AT = '2026-01-01T00:00:00.000Z'

function resolveCardOperation(raw: string): Operation | '*' {
  if (raw === '*' || validOperations.has(raw)) {
    return raw as Operation | '*'
  }
  return '*'
}

function resolveRuntimeOperation(raw: string): Operation {
  return validOperations.has(raw) ? (raw as Operation) : 'chat'
}

function buildEffectiveRateCard(
  card: PublicRateCardView,
  matrixEntry: MatrixEntry | undefined,
  modelPublicId?: string
): RateCard {
  const spec = card.pricing_spec
  let nextProgressive = spec.progressive
  if (spec.progressive && matrixEntry) {
    const filtered: NonNullable<RateCard['progressive']> = {
      ...spec.progressive,
    }
    for (const dim of Object.keys(matrixEntry.rates)) {
      delete filtered[dim as keyof typeof filtered]
    }
    nextProgressive = Object.keys(filtered).length > 0 ? filtered : undefined
  }
  const quantizers =
    spec.quantizers || matrixEntry?.quantizers
      ? { ...(spec.quantizers ?? {}), ...(matrixEntry?.quantizers ?? {}) }
      : undefined
  const reasoningRate = matrixEntry?.reasoning_rate ?? spec.reasoning_rate
  const minChargeAtoms = matrixEntry?.min_charge_atoms ?? spec.min_charge_atoms
  const maxChargeAtoms = matrixEntry?.max_charge_atoms ?? spec.max_charge_atoms

  return {
    id: card.id || 'estimate-card',
    side: 'CUSTOMER',
    currency: card.currency,
    basis: card.basis,
    model: modelPublicId || '*',
    operation: resolveCardOperation(card.operation),
    rates: matrixEntry ? { ...card.rates, ...matrixEntry.rates } : card.rates,
    ceilings: card.ceilings ?? {},
    ...(spec.media_pricing !== undefined
      ? { media_pricing: spec.media_pricing }
      : {}),
    ...(quantizers !== undefined ? { quantizers } : {}),
    ...(spec.cliff !== undefined ? { cliff: spec.cliff } : {}),
    ...(nextProgressive !== undefined ? { progressive: nextProgressive } : {}),
    ...(reasoningRate !== undefined ? { reasoning_rate: reasoningRate } : {}),
    ...(minChargeAtoms !== undefined
      ? { min_charge_atoms: minChargeAtoms }
      : {}),
    ...(maxChargeAtoms !== undefined
      ? { max_charge_atoms: maxChargeAtoms }
      : {}),
    ...(spec.formula !== undefined ? { formula: spec.formula } : {}),
  }
}

function makeUnavailableEstimate(
  currency: string,
  fxConverted: boolean,
  reason: string
): CostEstimateResult {
  return {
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
  }
}

export function evaluateRateCardViaKernel(
  input: RateCardEstimateInput
): CostEstimateResult {
  const { card, currencies } = input
  const matrixIndex =
    input.matrixIndex !== null && input.matrixIndex !== undefined
      ? input.matrixIndex
      : null
  const matrixEntry =
    matrixIndex !== null ? card.pricing_spec.matrix?.[matrixIndex] : undefined
  const effectiveCard = buildEffectiveRateCard(
    card,
    matrixEntry,
    input.modelPublicId
  )
  const fx = input.fxAtomRatio ?? null
  const fxConverted = Boolean(fx && input.outputCurrency)
  const currency =
    fx && input.outputCurrency ? input.outputCurrency : card.currency
  const modMultiplier = input.multiplier
    ? parseRational(input.multiplier)
    : UNIT_RATIONAL
  const combined = fx ? multiplyRational(modMultiplier, fx) : modMultiplier
  const mergedAttrs: Record<string, AttrValue> | undefined =
    matrixEntry?.match || input.attrs
      ? { ...(matrixEntry?.match ?? {}), ...(input.attrs ?? {}) }
      : undefined

  const snapshot: PricingSnapshot = {
    version: 1,
    rated_at: DETERMINISTIC_RATED_AT,
    side: 'CUSTOMER',
    currency,
    base_currency: card.currency,
    base_currency_decimals: currencyDecimalsFor(card.currency, currencies),
    rate_card_id: effectiveCard.id,
    basis: effectiveCard.basis,
    effective_card: effectiveCard,
    matched_matrix_index: matrixEntry ? matrixIndex : null,
    applied_modifiers: [],
    fx_version_id: null,
    fx_rate: null,
    atom_fx_rate: fx ? formatRational(fx) : null,
    combined_multiplier: formatRational(combined),
    ...(effectiveCard.formula
      ? {
          formula_context: {
            model: input.modelPublicId || '*',
            operation: resolveRuntimeOperation(card.operation),
            service_tier: input.serviceTier ?? 'standard',
            execution_mode: input.executionMode ?? 'SYNC',
            ...(mergedAttrs ? { attrs: mergedAttrs } : {}),
          },
        }
      : {}),
  }

  let compiled: ReturnType<typeof compileSnapshot>
  try {
    compiled = compileSnapshot(snapshot)
  } catch {
    return makeUnavailableEstimate(
      currency,
      fxConverted,
      '该计费规则暂不支持前端离线估算，实际费用以结算账单为准。'
    )
  }

  if (
    compiled.card.formula?.usesSupplierCost ||
    effectiveCard.formula?.mode === 'cost_plus'
  ) {
    return makeUnavailableEstimate(
      currency,
      fxConverted,
      '该价卡采用成本加成动态公式，实际费用按上游实时成本核算，暂不支持前端离线估算。'
    )
  }

  const sanitized = sanitizeUsageForKernel(effectiveCard, input.usage)
  let result: ReturnType<typeof evaluateCompiledSnapshotInternal>
  try {
    result = evaluateCompiledSnapshotInternal(compiled, sanitized.usage, {
      collectBreakdown: true,
      inputCharacters: input.inputCharacters ?? sanitized.inputCharacters,
      attrs: mergedAttrs,
      estimatedInputTokens:
        input.estimatedInputTokens ?? sanitized.estimatedInputTokens,
      outputBound: input.outputBound ?? sanitized.outputBound,
      requestMetrics: input.requestMetrics,
      customMetrics: input.customMetrics,
    })
  } catch {
    return makeUnavailableEstimate(
      currency,
      fxConverted,
      effectiveCard.formula
        ? '该计费公式依赖运行时请求或响应指标，暂不支持前端离线估算，实际费用以结算账单为准。'
        : '当前输入的用量组合存在冲突，请检查媒体或缓存分项是否超过总 Token 数。'
    )
  }

  const preBase: ExactRational = {
    numerator: BigInt(result.pre_modifier_numerator),
    denominator: BigInt(result.pre_modifier_denominator),
  }
  const preModifierAtoms = ceilRational(
    fx ? multiplyRational(preBase, fx) : preBase
  )
  const totalAtoms = result.total_atoms
  const savingsAtoms =
    preModifierAtoms > totalAtoms ? preModifierAtoms - totalAtoms : 0n

  const breakdown: CostBreakdownItem[] = []
  for (const comp of result.components) {
    const compNum = BigInt(comp.numerator)
    if (comp.curve === 'FORMULA' && compNum <= 0n) continue
    const compBase: ExactRational = {
      numerator: compNum,
      denominator: BigInt(comp.denominator),
    }
    const atoms = ceilRational(
      multiplyRational(compBase, compiled.combinedMultiplier)
    )
    const isFormulaTerm = comp.curve === 'FORMULA'
    breakdown.push({
      dimension: comp.dimension,
      label: isFormulaTerm ? comp.dimension : dimensionLabel(comp.dimension),
      rawQuantity: isFormulaTerm ? '公式分项' : comp.raw_quantity,
      quantizedQuantity: isFormulaTerm ? '公式分项' : comp.quantized_quantity,
      atoms,
      formatted: formatCurrencyAtoms(atoms, currency, { catalog: currencies }),
    })
  }

  const matchedCliffTierIndex = result.matched_cliff_tier_index
  const matchedCliffMinDriver =
    matchedCliffTierIndex !== null
      ? (effectiveCard.cliff?.tiers[matchedCliffTierIndex]?.min_driver ?? null)
      : null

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
    matchedCliffTierIndex,
    matchedCliffMinDriver,
    clampedBy: result.clamped_by,
    ...(effectiveCard.formula ? { formulaUnavailableReason: null } : {}),
    breakdown,
  }
}
