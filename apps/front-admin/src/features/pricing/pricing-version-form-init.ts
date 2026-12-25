import { type Dimension } from '@gateway/ai/values'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import { type PriceVersionView, type PricingOperation } from '@/api/pricing'
import { atomRationalToDisplayRate, isPerMillionDimension } from '@/lib/pricing'
import {
  EXTRA_SIMPLE_DIMENSIONS,
  type ExtraRateRow,
} from './pricing-formula-helpers'
import {
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'
import {
  createInitialImageMatrix,
  createInitialMediaMatrix,
  detectInitialImageBillingMode,
  detectInitialMediaDimension,
  nextPriceRowId,
} from './pricing-version-payload'
import { type CliffRow } from './pricing-version-text-fields'

export type ImagePricingState = {
  billingMode: 'per_image' | 'image_tokens'
  baseRate: string
  inputTokenRate: string
  outputTokenRate: string
  matrix: ImageMatrixRow[]
}

export type MediaPricingState = {
  dim: Dimension
  baseRate: string
  quantizerMinUnits: string
  quantizerStep: string
  matrix: MediaMatrixRow[]
}

export function createInitialImageState(
  initialVersion: PriceVersionView | null | undefined,
  currency: string,
  registry: CurrencyRegistry
): ImagePricingState {
  return {
    billingMode: detectInitialImageBillingMode(initialVersion),
    baseRate: atomRationalToDisplayRate(
      initialVersion?.rates.images,
      currency,
      false,
      registry
    ),
    inputTokenRate: atomRationalToDisplayRate(
      initialVersion?.rates.image_input_tokens,
      currency,
      true,
      registry
    ),
    outputTokenRate: atomRationalToDisplayRate(
      initialVersion?.rates.image_output_tokens,
      currency,
      true,
      registry
    ),
    matrix: createInitialImageMatrix(initialVersion, currency, registry),
  }
}

export function createInitialMediaState(
  initialVersion: PriceVersionView | null | undefined,
  operation: PricingOperation,
  currency: string,
  registry: CurrencyRegistry
): MediaPricingState {
  const initMediaDim = detectInitialMediaDimension(initialVersion, operation)
  return {
    dim: initMediaDim,
    baseRate: atomRationalToDisplayRate(
      initialVersion?.rates[initMediaDim],
      currency,
      isPerMillionDimension(initMediaDim),
      registry
    ),
    quantizerMinUnits:
      initialVersion?.pricing_spec.quantizers?.[initMediaDim]?.min_units ?? '',
    quantizerStep:
      initialVersion?.pricing_spec.quantizers?.[initMediaDim]?.step ?? '',
    matrix: createInitialMediaMatrix(
      initialVersion,
      currency,
      initMediaDim,
      registry
    ),
  }
}

export function createDefaultCliffRow(): CliffRow {
  return {
    id: nextPriceRowId('cliff'),
    minDriver: '200000',
    input: '',
    output: '',
    cacheRead: '',
    reasoning: '',
  }
}

export function createDefaultExtraRate(
  existing: readonly ExtraRateRow[]
): ExtraRateRow {
  const used = new Set(existing.map((row) => row.dimension))
  const nextDim =
    EXTRA_SIMPLE_DIMENSIONS.find((item) => !used.has(item.value))?.value ??
    'requests'
  return { id: nextPriceRowId('extra'), dimension: nextDim, rate: '' }
}

export function createDefaultImageRow(): ImageMatrixRow {
  return {
    id: nextPriceRowId('img'),
    size: '1024x1024',
    imageSizeTier: '',
    quality: 'high',
    background: '',
    rate: '',
  }
}

export function createDefaultMediaRow(
  modality: 'text' | 'image' | 'video' | 'audio'
): MediaMatrixRow {
  return {
    id: nextPriceRowId('med'),
    resolution: modality === 'video' ? '1080p' : '',
    hasAudio: modality === 'video' ? 'true' : 'any',
    aspectRatio: '',
    voice: '',
    rate: '',
  }
}
