import { type Dimension } from '@gateway/ai/values'
import {
  atomsToDecimal,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { type PricingSide, type Rational } from '@gateway/kernel'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import {
  atomRationalToDisplayRate,
  isPerMillionDimension,
  operationModality,
} from '@/lib/pricing'
import {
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

export const EDITABLE_CLIFF_RATE_DIMS = new Set<Dimension>([
  'input_tokens',
  'output_tokens',
  'cached_input_tokens',
])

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

export function extractPreservedCliffRates(
  rates: Partial<Record<Dimension, Rational>> | undefined
): Partial<Record<Dimension, Rational>> | undefined {
  if (!rates) return undefined
  const preserved: Partial<Record<Dimension, Rational>> = {}
  for (const [dim, value] of Object.entries(rates)) {
    if (!value) continue
    const typedDim = dim as Dimension
    if (EDITABLE_CLIFF_RATE_DIMS.has(typedDim)) continue
    preserved[typedDim] = value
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
    const inputTokenRate = entry.rates.image_input_tokens
      ? atomRationalToDisplayRate(
          entry.rates.image_input_tokens,
          initCurrency,
          true,
          registry
        )
      : ''
    const preservedRates: Partial<Record<Dimension, Rational>> = {}
    for (const [dim, value] of Object.entries(entry.rates)) {
      if (!value) continue
      const typedDim = dim as Dimension
      if (typedDim === rateDim || typedDim === 'image_input_tokens') continue
      preservedRates[typedDim] = value
    }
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
      ...(inputTokenRate ? { inputTokenRate } : {}),
      ...(Object.keys(preservedRates).length > 0 ? { preservedRates } : {}),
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
