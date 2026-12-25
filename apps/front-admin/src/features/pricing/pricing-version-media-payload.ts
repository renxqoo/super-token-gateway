import { type AttrValue, type Dimension } from '@gateway/ai/values'
import { type CurrencyRegistry } from '@gateway/console-ui/lib/money'
import {
  type MatrixEntry,
  type PricingSpec,
  type Quantizer,
  type Rational,
} from '@gateway/kernel'
import { type PricingBasis } from '@/api/pricing'
import { displayRateToAtomRational, isPerMillionDimension } from '@/lib/pricing'
import {
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'

export function applyImagePricingPayload({
  currency,
  imageBillingMode,
  imageBaseRate,
  imageInputTokenRate,
  imageOutputTokenRate,
  imageMatrix,
  preserveInitialRates,
  registry,
  rates,
  pricingSpec,
}: {
  currency: string
  imageBillingMode: 'per_image' | 'image_tokens'
  imageBaseRate: string
  imageInputTokenRate: string
  imageOutputTokenRate: string
  imageMatrix: readonly ImageMatrixRow[]
  preserveInitialRates: boolean
  registry: CurrencyRegistry
  rates: Partial<Record<Dimension, Rational>>
  pricingSpec: PricingSpec
}) {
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
  if (imageMatrix.length === 0) return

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
    const entryRates: Partial<Record<Dimension, Rational>> = {}
    if (preserveInitialRates && row.preservedRates) {
      for (const [dim, value] of Object.entries(row.preservedRates)) {
        if (value) entryRates[dim as Dimension] = value
      }
    }
    if (row.inputTokenRate?.trim()) {
      entryRates.image_input_tokens = displayRateToAtomRational(
        row.inputTokenRate,
        currency,
        true,
        registry
      )
    }
    if (row.rate.trim()) {
      entryRates[targetDim] = displayRateToAtomRational(
        row.rate,
        currency,
        perMillion,
        registry
      )
    }
    if (Object.keys(entryRates).length === 0) {
      throw new Error(`图片矩阵第 ${idx + 1} 行必须填写单价`)
    }
    return { match, rates: entryRates }
  })
  pricingSpec.matrix = matrixEntries
}

export function applyMediaPricingPayload({
  currency,
  mediaDim,
  mediaBaseRate,
  quantizerMinUnits,
  quantizerStep,
  mediaMatrix,
  registry,
  rates,
  pricingSpec,
}: {
  currency: string
  mediaDim: Dimension
  mediaBaseRate: string
  quantizerMinUnits: string
  quantizerStep: string
  mediaMatrix: readonly MediaMatrixRow[]
  registry: CurrencyRegistry
  rates: Partial<Record<Dimension, Rational>>
  pricingSpec: PricingSpec
}): PricingBasis {
  const perMillion = isPerMillionDimension(mediaDim)
  const basis: PricingBasis =
    mediaDim === 'characters' ? 'INPUT_CHARACTERS' : 'PROVIDER_USAGE'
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
  return basis
}
