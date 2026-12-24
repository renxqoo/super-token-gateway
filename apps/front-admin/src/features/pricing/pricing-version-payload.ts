import { type AttrValue, type Dimension } from '@gateway/ai/values'
import {
  type CliffRule,
  type MatrixEntry,
  type PricingSide,
  type PricingSpec,
  type Quantizer,
  type Rational,
} from '@gateway/kernel'
import {
  type CreatePriceVersionInput,
  type PriceVersionView,
  type PricingBasis,
  type PricingOperation,
} from '@/api/pricing'
import { localInputToIso } from '@/lib/datetime'
import {
  atomsToDecimal,
  decimalToAtoms,
  isValidCurrencyAmount,
  type CurrencyRegistry,
} from '@/lib/money'
import {
  atomRationalToDisplayRate,
  displayRateToAtomRational,
  isPerMillionDimension,
  operationModality,
} from '@/lib/pricing'
import {
  buildFormulaSpecFromCostPlus,
  buildFormulaSpecFromForm,
  EXTRA_SIMPLE_DIMENSIONS,
  type CostPlusFormState,
  type ExtraRateRow,
  type FormulaFormState,
  type PricingEditorMode,
} from './pricing-formula-helpers'
import {
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'
import { type CliffRow } from './pricing-version-text-fields'

export const WILDCARD_MODEL = '__wildcard__'

export type TextFieldState = {
  textInput: string
  textOutput: string
  textCacheRead: string
  textCacheWrite5m: string
  textCacheWrite1h: string
  textReasoning: string
  searchUnitRate: string
  minCharge: string
  maxCharge: string
}

export type PriceVersionFormValues = {
  editorMode: PricingEditorMode
  modelId: string
  operation: PricingOperation
  side: PricingSide
  currency: string
  effectiveFrom: string
  textFields: TextFieldState
  extraRates?: readonly ExtraRateRow[]
  cliffEnabled: boolean
  cliffRows: readonly CliffRow[]
  imageBillingMode: 'per_image' | 'image_tokens'
  imageBaseRate: string
  imageInputTokenRate: string
  imageOutputTokenRate: string
  imageMatrix: readonly ImageMatrixRow[]
  mediaDim: Dimension
  mediaBaseRate: string
  quantizerMinUnits: string
  quantizerStep: string
  mediaMatrix: readonly MediaMatrixRow[]
  formulaState: FormulaFormState
  costPlusState: CostPlusFormState
  initialVersion?: PriceVersionView | null
}

export function nextPriceRowId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export function defaultMediaDimensionForOperation(
  op: PricingOperation
): Dimension {
  if (op === 'videos') return 'video_seconds'
  if (op === 'speech') return 'characters'
  return 'audio_seconds'
}

export function detectInitialMediaDimension(
  initialVersion: PriceVersionView | null | undefined,
  fallbackOp: PricingOperation
): Dimension {
  if (initialVersion) {
    for (const dim of Object.keys(initialVersion.rates) as Dimension[]) {
      if (
        dim === 'video_seconds' ||
        dim === 'video_ms' ||
        dim === 'audio_seconds' ||
        dim === 'audio_ms' ||
        dim === 'music_ms' ||
        dim === 'characters'
      ) {
        return dim
      }
    }
  }
  return defaultMediaDimensionForOperation(fallbackOp)
}

export function detectInitialImageBillingMode(
  initialVersion: PriceVersionView | null | undefined
): 'per_image' | 'image_tokens' {
  return initialVersion &&
    (initialVersion.rates.image_output_tokens ||
      initialVersion.rates.image_input_tokens)
    ? 'image_tokens'
    : 'per_image'
}

export function createInitialTextFields(
  initialVersion: PriceVersionView | null | undefined,
  initCurrency: string,
  registry: CurrencyRegistry
): TextFieldState {
  return {
    textInput: atomRationalToDisplayRate(
      initialVersion?.rates.input_tokens,
      initCurrency,
      true,
      registry
    ),
    textOutput: atomRationalToDisplayRate(
      initialVersion?.rates.output_tokens,
      initCurrency,
      true,
      registry
    ),
    textCacheRead: atomRationalToDisplayRate(
      initialVersion?.rates.cached_input_tokens,
      initCurrency,
      true,
      registry
    ),
    textCacheWrite5m: atomRationalToDisplayRate(
      initialVersion?.rates.cache_write_5m_tokens,
      initCurrency,
      true,
      registry
    ),
    textCacheWrite1h: atomRationalToDisplayRate(
      initialVersion?.rates.cache_write_1h_tokens,
      initCurrency,
      true,
      registry
    ),
    textReasoning: atomRationalToDisplayRate(
      initialVersion?.pricing_spec.reasoning_rate,
      initCurrency,
      true,
      registry
    ),
    searchUnitRate: atomRationalToDisplayRate(
      initialVersion?.rates.search_units,
      initCurrency,
      false,
      registry
    ),
    minCharge: initialVersion?.pricing_spec.min_charge_atoms
      ? atomsToDecimal(
          initialVersion.pricing_spec.min_charge_atoms,
          initCurrency,
          { registry }
        )
      : '',
    maxCharge: initialVersion?.pricing_spec.max_charge_atoms
      ? atomsToDecimal(
          initialVersion.pricing_spec.max_charge_atoms,
          initCurrency,
          { registry }
        )
      : '',
  }
}

export function createInitialExtraRates(
  initialVersion: PriceVersionView | null | undefined,
  initCurrency: string,
  registry: CurrencyRegistry
): ExtraRateRow[] {
  if (
    !initialVersion ||
    operationModality(initialVersion.operation) !== 'text'
  ) {
    return []
  }
  const extraDimSet = new Set(EXTRA_SIMPLE_DIMENSIONS.map((d) => d.value))
  const rows: ExtraRateRow[] = []
  for (const [dim, rate] of Object.entries(initialVersion.rates)) {
    if (!rate) continue
    const typedDim = dim as Dimension
    if (typedDim === 'search_units' && initialVersion.operation === 'rerank') {
      continue
    }
    if (!extraDimSet.has(typedDim)) continue
    rows.push({
      id: nextPriceRowId('extra'),
      dimension: typedDim,
      rate: atomRationalToDisplayRate(
        rate,
        initCurrency,
        isPerMillionDimension(typedDim),
        registry
      ),
    })
  }
  return rows
}

const PRESERVED_CLIFF_CACHE_WRITE_DIMS = [
  'cache_write_5m_tokens',
  'cache_write_1h_tokens',
  'cache_write_tokens',
] as const

function extractPreservedCliffRates(
  rates: Partial<Record<Dimension, Rational>> | undefined
): Partial<Record<Dimension, Rational>> | undefined {
  if (!rates) return undefined
  const preserved: Partial<Record<Dimension, Rational>> = {}
  for (const dim of PRESERVED_CLIFF_CACHE_WRITE_DIMS) {
    const value = rates[dim]
    if (value) preserved[dim] = value
  }
  return Object.keys(preserved).length > 0 ? preserved : undefined
}

export function createInitialCliffRows(
  initialVersion: PriceVersionView | null | undefined,
  initCurrency: string,
  registry: CurrencyRegistry
): CliffRow[] {
  const existing = initialVersion?.pricing_spec.cliff?.tiers
  if (existing && existing.length > 0) {
    return existing.map((tier) => {
      const preservedRates = extractPreservedCliffRates(tier.rates)
      return {
        id: nextPriceRowId('cliff'),
        minDriver: tier.min_driver,
        input: atomRationalToDisplayRate(
          tier.rates.input_tokens,
          initCurrency,
          true,
          registry
        ),
        output: atomRationalToDisplayRate(
          tier.rates.output_tokens,
          initCurrency,
          true,
          registry
        ),
        cacheRead: atomRationalToDisplayRate(
          tier.rates.cached_input_tokens,
          initCurrency,
          true,
          registry
        ),
        reasoning: atomRationalToDisplayRate(
          tier.reasoning_rate,
          initCurrency,
          true,
          registry
        ),
        ...(preservedRates ? { preservedRates } : {}),
      }
    })
  }
  return [
    {
      id: nextPriceRowId('cliff'),
      minDriver: '0',
      input: '',
      output: '',
      cacheRead: '',
      reasoning: '',
    },
    {
      id: nextPriceRowId('cliff'),
      minDriver: '128000',
      input: '',
      output: '',
      cacheRead: '',
      reasoning: '',
    },
  ]
}

export function createInitialImageMatrix(
  initialVersion: PriceVersionView | null | undefined,
  initCurrency: string,
  registry: CurrencyRegistry
): ImageMatrixRow[] {
  if (
    !initialVersion ||
    operationModality(initialVersion.operation) !== 'image' ||
    !initialVersion.pricing_spec.matrix
  ) {
    return []
  }
  return initialVersion.pricing_spec.matrix.map((entry) => {
    const rateDim: Dimension = entry.rates.image_output_tokens
      ? 'image_output_tokens'
      : 'images'
    return {
      id: nextPriceRowId('img'),
      size: typeof entry.match.size === 'string' ? entry.match.size : '',
      imageSizeTier:
        typeof entry.match.image_size_tier === 'string'
          ? entry.match.image_size_tier
          : '',
      quality:
        typeof entry.match.quality === 'string' ? entry.match.quality : '',
      background:
        typeof entry.match.background === 'string'
          ? entry.match.background
          : '',
      rate: atomRationalToDisplayRate(
        entry.rates[rateDim],
        initCurrency,
        isPerMillionDimension(rateDim),
        registry
      ),
    }
  })
}

export function createInitialMediaMatrix(
  initialVersion: PriceVersionView | null | undefined,
  initCurrency: string,
  fallbackDim: Dimension,
  registry: CurrencyRegistry
): MediaMatrixRow[] {
  if (!initialVersion || !initialVersion.pricing_spec.matrix) return []
  const mod = operationModality(initialVersion.operation)
  if (mod !== 'video' && mod !== 'audio') return []
  return initialVersion.pricing_spec.matrix.map((entry) => {
    const rateDim =
      (Object.keys(entry.rates)[0] as Dimension | undefined) ?? fallbackDim
    return {
      id: nextPriceRowId('med'),
      resolution:
        typeof entry.match.resolution === 'string'
          ? entry.match.resolution
          : '',
      hasAudio:
        entry.match.has_audio === true
          ? 'true'
          : entry.match.has_audio === false
            ? 'false'
            : 'any',
      aspectRatio:
        typeof entry.match.aspect_ratio === 'string'
          ? entry.match.aspect_ratio
          : '',
      voice: typeof entry.match.voice === 'string' ? entry.match.voice : '',
      rate: atomRationalToDisplayRate(
        entry.rates[rateDim],
        initCurrency,
        isPerMillionDimension(rateDim),
        registry
      ),
    }
  })
}

export function buildPriceVersionPayload(
  values: PriceVersionFormValues,
  registry: CurrencyRegistry,
  allowNegativeMargin: boolean
): CreatePriceVersionInput {
  const {
    editorMode,
    modelId,
    operation,
    side,
    currency,
    effectiveFrom,
    textFields,
    cliffEnabled,
    cliffRows,
    imageBillingMode,
    imageBaseRate,
    imageInputTokenRate,
    imageOutputTokenRate,
    imageMatrix,
    mediaDim,
    mediaBaseRate,
    quantizerMinUnits,
    quantizerStep,
    mediaMatrix,
    formulaState,
    costPlusState,
    initialVersion,
  } = values
  const preserveInitialRates =
    !initialVersion || initialVersion.currency === currency

  const effectiveIso = effectiveFrom
    ? localInputToIso(effectiveFrom)
    : undefined
  if (effectiveFrom && !effectiveIso) {
    throw new Error('生效时间格式无效')
  }

  if (editorMode === 'cost_plus') {
    if (side === 'SUPPLIER') {
      throw new Error('成本加成模式仅支持客户售价 (CUSTOMER) 侧')
    }
    const formula = buildFormulaSpecFromCostPlus(costPlusState)
    return {
      model_id: modelId === WILDCARD_MODEL ? null : modelId,
      operation,
      side,
      currency,
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: { formula },
      ...(effectiveIso ? { effective_from: effectiveIso } : {}),
      source: 'MANUAL',
      ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
    }
  }

  if (editorMode === 'formula') {
    const formula = buildFormulaSpecFromForm(formulaState)
    return {
      model_id: modelId === WILDCARD_MODEL ? null : modelId,
      operation,
      side,
      currency,
      basis: 'PROVIDER_USAGE',
      rates: {},
      ceilings: {},
      pricing_spec: { formula },
      ...(effectiveIso ? { effective_from: effectiveIso } : {}),
      source: 'MANUAL',
      ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
    }
  }

  const modality = operationModality(operation)
  const rates: Partial<Record<Dimension, Rational>> = {}
  const pricingSpec: PricingSpec = {}
  let basis: PricingBasis = 'PROVIDER_USAGE'

  if (modality === 'text') {
    if (textFields.textInput.trim()) {
      rates.input_tokens = displayRateToAtomRational(
        textFields.textInput,
        currency,
        true,
        registry
      )
    }
    if (textFields.textOutput.trim()) {
      rates.output_tokens = displayRateToAtomRational(
        textFields.textOutput,
        currency,
        true,
        registry
      )
    }
    if (textFields.textCacheRead.trim()) {
      rates.cached_input_tokens = displayRateToAtomRational(
        textFields.textCacheRead,
        currency,
        true,
        registry
      )
    }
    if (textFields.textCacheWrite5m.trim()) {
      rates.cache_write_5m_tokens = displayRateToAtomRational(
        textFields.textCacheWrite5m,
        currency,
        true,
        registry
      )
    }
    if (textFields.textCacheWrite1h.trim()) {
      rates.cache_write_1h_tokens = displayRateToAtomRational(
        textFields.textCacheWrite1h,
        currency,
        true,
        registry
      )
    }
    if (operation === 'rerank' && textFields.searchUnitRate.trim()) {
      rates.search_units = displayRateToAtomRational(
        textFields.searchUnitRate,
        currency,
        false,
        registry
      )
    }
    for (const row of values.extraRates ?? []) {
      if (!row.rate.trim()) continue
      rates[row.dimension] = displayRateToAtomRational(
        row.rate,
        currency,
        isPerMillionDimension(row.dimension),
        registry
      )
    }
    if (textFields.textReasoning.trim()) {
      pricingSpec.reasoning_rate = displayRateToAtomRational(
        textFields.textReasoning,
        currency,
        true,
        registry
      )
    }
    if (cliffEnabled) {
      if (cliffRows.length < 2) {
        throw new Error('长上下文阶梯至少需要 2 个档位（含 0 起始档）')
      }
      const initialCliffTiers = initialVersion?.pricing_spec.cliff?.tiers ?? []
      const tiers: CliffRule['tiers'] = cliffRows.map((row, idx) => {
        const minStr = idx === 0 ? '0' : row.minDriver.trim()
        if (!/^(0|[1-9][0-9]*)$/.test(minStr)) {
          throw new Error(`第 ${idx + 1} 档起始 Token 阈值必须为非负整数`)
        }
        const tierRates: Partial<Record<Dimension, Rational>> = {}
        if (preserveInitialRates) {
          const fallbackTier =
            initialCliffTiers.find((t) => t.min_driver === minStr) ??
            initialCliffTiers[idx]
          const preserved =
            row.preservedRates ??
            extractPreservedCliffRates(fallbackTier?.rates)
          if (preserved) {
            for (const dim of PRESERVED_CLIFF_CACHE_WRITE_DIMS) {
              const preservedRate = preserved[dim]
              if (preservedRate) tierRates[dim] = preservedRate
            }
          }
        }
        if (row.input.trim()) {
          tierRates.input_tokens = displayRateToAtomRational(
            row.input,
            currency,
            true,
            registry
          )
        }
        if (row.output.trim()) {
          tierRates.output_tokens = displayRateToAtomRational(
            row.output,
            currency,
            true,
            registry
          )
        }
        if (row.cacheRead.trim()) {
          tierRates.cached_input_tokens = displayRateToAtomRational(
            row.cacheRead,
            currency,
            true,
            registry
          )
        }
        if (Object.keys(tierRates).length === 0) {
          throw new Error(`第 ${idx + 1} 档至少需填写一项单价`)
        }
        return {
          min_driver: minStr,
          rates: tierRates,
          ...(row.reasoning.trim()
            ? {
                reasoning_rate: displayRateToAtomRational(
                  row.reasoning,
                  currency,
                  true,
                  registry
                ),
              }
            : {}),
        }
      })
      const initialDriver = initialVersion?.pricing_spec.cliff?.driver
      const driver: Dimension[] =
        initialDriver && initialDriver.length > 0
          ? [...initialDriver]
          : ['input_tokens']
      pricingSpec.cliff = { driver, tiers }
    }
  } else if (modality === 'image') {
    if (imageBillingMode === 'per_image') {
      if (imageBaseRate.trim()) {
        rates.images = displayRateToAtomRational(
          imageBaseRate,
          currency,
          false,
          registry
        )
      }
    } else {
      if (imageInputTokenRate.trim()) {
        rates.image_input_tokens = displayRateToAtomRational(
          imageInputTokenRate,
          currency,
          true,
          registry
        )
      }
      if (imageOutputTokenRate.trim()) {
        rates.image_output_tokens = displayRateToAtomRational(
          imageOutputTokenRate,
          currency,
          true,
          registry
        )
      }
    }
    if (imageMatrix.length > 0) {
      const targetDim: Dimension =
        imageBillingMode === 'per_image' ? 'images' : 'image_output_tokens'
      const perMillion = isPerMillionDimension(targetDim)
      const matrixEntries: MatrixEntry[] = imageMatrix.map((row, idx) => {
        const match: Record<string, AttrValue> = {}
        if (row.size.trim()) match.size = row.size.trim()
        if (row.imageSizeTier.trim()) {
          match.image_size_tier = row.imageSizeTier.trim()
        }
        if (row.quality.trim()) match.quality = row.quality.trim()
        if (row.background.trim()) match.background = row.background.trim()
        if (Object.keys(match).length === 0) {
          throw new Error(`图片矩阵第 ${idx + 1} 行至少需填写一个属性条件`)
        }
        if (!row.rate.trim()) {
          throw new Error(`图片矩阵第 ${idx + 1} 行必须填写单价`)
        }
        return {
          match,
          rates: {
            [targetDim]: displayRateToAtomRational(
              row.rate,
              currency,
              perMillion,
              registry
            ),
          },
        }
      })
      pricingSpec.matrix = matrixEntries
    }
  } else {
    const perMillion = isPerMillionDimension(mediaDim)
    if (mediaDim === 'characters') basis = 'INPUT_CHARACTERS'
    if (mediaBaseRate.trim()) {
      rates[mediaDim] = displayRateToAtomRational(
        mediaBaseRate,
        currency,
        perMillion,
        registry
      )
    }
    if (quantizerMinUnits.trim() || quantizerStep.trim()) {
      const quantizer: Quantizer = {}
      if (quantizerMinUnits.trim()) {
        quantizer.min_units = quantizerMinUnits.trim()
      }
      if (quantizerStep.trim()) quantizer.step = quantizerStep.trim()
      pricingSpec.quantizers = { [mediaDim]: quantizer }
    }
    if (mediaMatrix.length > 0) {
      const matrixEntries: MatrixEntry[] = mediaMatrix.map((row, idx) => {
        const match: Record<string, AttrValue> = {}
        if (row.resolution.trim()) match.resolution = row.resolution.trim()
        if (row.hasAudio === 'true') match.has_audio = true
        if (row.hasAudio === 'false') match.has_audio = false
        if (row.aspectRatio.trim()) match.aspect_ratio = row.aspectRatio.trim()
        if (row.voice.trim()) match.voice = row.voice.trim()
        if (Object.keys(match).length === 0) {
          throw new Error(`音视频矩阵第 ${idx + 1} 行至少需填写一个属性条件`)
        }
        if (!row.rate.trim()) {
          throw new Error(`音视频矩阵第 ${idx + 1} 行必须填写单价`)
        }
        return {
          match,
          rates: {
            [mediaDim]: displayRateToAtomRational(
              row.rate,
              currency,
              perMillion,
              registry
            ),
          },
        }
      })
      pricingSpec.matrix = matrixEntries
    }
  }

  if (textFields.minCharge.trim()) {
    if (
      !isValidCurrencyAmount(textFields.minCharge, currency, {
        allowZero: true,
        registry,
      })
    ) {
      throw new Error(`单笔最低扣费格式无效（${currency}）`)
    }
    pricingSpec.min_charge_atoms = decimalToAtoms(
      textFields.minCharge,
      currency,
      { allowZero: true, registry }
    )
  }
  if (textFields.maxCharge.trim()) {
    if (
      !isValidCurrencyAmount(textFields.maxCharge, currency, {
        allowZero: true,
        registry,
      })
    ) {
      throw new Error(`单笔最高封顶格式无效（${currency}）`)
    }
    pricingSpec.max_charge_atoms = decimalToAtoms(
      textFields.maxCharge,
      currency,
      { allowZero: true, registry }
    )
  }

  if (
    preserveInitialRates &&
    initialVersion?.pricing_spec.progressive &&
    Object.keys(initialVersion.pricing_spec.progressive).length > 0
  ) {
    pricingSpec.progressive = initialVersion.pricing_spec.progressive
  }

  if (
    Object.keys(rates).length === 0 &&
    !pricingSpec.cliff &&
    (!pricingSpec.matrix || pricingSpec.matrix.length === 0) &&
    !pricingSpec.reasoning_rate &&
    !pricingSpec.progressive
  ) {
    throw new Error('请至少填写一项基础单价、阶梯档位或属性矩阵费率')
  }

  return {
    model_id: modelId === WILDCARD_MODEL ? null : modelId,
    operation,
    side,
    currency,
    basis,
    rates,
    ceilings: {},
    pricing_spec: pricingSpec,
    ...(effectiveIso ? { effective_from: effectiveIso } : {}),
    source: 'MANUAL',
    ...(allowNegativeMargin ? { allow_negative_margin: true } : {}),
  }
}
