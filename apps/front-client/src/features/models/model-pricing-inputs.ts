import {
  cacheWritePartitionMatches,
  dimensions,
  type Dimension,
  type Usage,
} from '@gateway/ai/values'
import {
  compileFormulaSpec,
  type MatrixEntry,
  type Quantizer,
  type RateCard,
  type Rational,
} from '@gateway/kernel'
import { type PublicRateCardView } from '@/api/marketplace'
import { isDecimalUsageDimension } from './model-pricing-format'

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

const validUsageKeys = new Set<string>([...dimensions, 'reasoning_tokens'])
const mediaInputDimensions: readonly Dimension[] = [
  'audio_input_tokens',
  'image_input_tokens',
  'video_input_tokens',
]
const mediaOutputDimensions: readonly Dimension[] = [
  'audio_output_tokens',
  'image_output_tokens',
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
      if (compiled.expr.referencedRequestMetrics.includes('est_input_tokens')) {
        present.add('input_tokens')
      }
      if (compiled.expr.referencedRequestMetrics.includes('output_bound')) {
        present.add('output_tokens')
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

function normalizeUsageValue(
  raw: string | undefined,
  dimension: string
): string | undefined {
  if (raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  if (isDecimalUsageDimension(dimension)) {
    const match = /^([0-9]+)(?:\.([0-9]{1,18}))?$/.exec(trimmed)
    if (!match) return undefined
    const whole = BigInt(match[1]!).toString()
    return match[2] !== undefined ? `${whole}.${match[2]}` : whole
  }
  if (!/^[0-9]+$/.test(trimmed)) return undefined
  return BigInt(trimmed).toString()
}

function collectPricedDimensions(card: RateCard): {
  dims: Set<Dimension>
  hasReasoning: boolean
} {
  const dims = new Set<Dimension>()
  for (const dim of Object.keys(card.rates)) dims.add(dim as Dimension)
  if (card.progressive) {
    for (const dim of Object.keys(card.progressive)) dims.add(dim as Dimension)
  }
  let hasReasoning = card.reasoning_rate !== undefined
  if (card.cliff) {
    for (const tier of card.cliff.tiers) {
      for (const dim of Object.keys(tier.rates)) dims.add(dim as Dimension)
      if (tier.reasoning_rate !== undefined) hasReasoning = true
    }
  }
  return { dims, hasReasoning }
}

function reconcileCacheWriteUsage(usage: Usage, pricedDims: Set<Dimension>) {
  const has12h =
    pricedDims.has('cache_write_12h_tokens') ||
    usage.cache_write_12h_tokens !== undefined
  if (has12h) {
    delete usage.cache_write_5m_tokens
    delete usage.cache_write_1h_tokens
    if (usage.cache_write_12h_tokens !== undefined) {
      const w12 = BigInt(usage.cache_write_12h_tokens)
      const wTot = BigInt(usage.cache_write_tokens ?? '0')
      usage.cache_write_tokens = (wTot < w12 ? w12 : wTot).toString()
    }
    return
  }

  const hasTtl5m = pricedDims.has('cache_write_5m_tokens')
  const hasTtl1h = pricedDims.has('cache_write_1h_tokens')
  const hasAgg = pricedDims.has('cache_write_tokens')

  if (hasTtl5m || hasTtl1h) {
    const anyCacheWrite =
      (usage.cache_write_tokens !== undefined &&
        usage.cache_write_tokens !== '0') ||
      (usage.cache_write_5m_tokens !== undefined &&
        usage.cache_write_5m_tokens !== '0') ||
      (usage.cache_write_1h_tokens !== undefined &&
        usage.cache_write_1h_tokens !== '0')
    if (anyCacheWrite) {
      if (hasTtl5m && usage.cache_write_5m_tokens === undefined) {
        usage.cache_write_5m_tokens = '0'
      }
      if (hasTtl1h && usage.cache_write_1h_tokens === undefined) {
        usage.cache_write_1h_tokens = '0'
      }
    }
    if (
      usage.cache_write_tokens !== undefined &&
      !cacheWritePartitionMatches(
        usage.cache_write_tokens,
        usage.cache_write_5m_tokens,
        usage.cache_write_1h_tokens
      )
    ) {
      const w5 = BigInt(usage.cache_write_5m_tokens ?? '0')
      const w1 = BigInt(usage.cache_write_1h_tokens ?? '0')
      usage.cache_write_tokens = (w5 + w1).toString()
    }
    return
  }

  if (hasAgg) {
    if (
      usage.cache_write_tokens === undefined &&
      (usage.cache_write_5m_tokens !== undefined ||
        usage.cache_write_1h_tokens !== undefined)
    ) {
      const w5 = BigInt(usage.cache_write_5m_tokens ?? '0')
      const w1 = BigInt(usage.cache_write_1h_tokens ?? '0')
      usage.cache_write_tokens = (w5 + w1).toString()
      usage.cache_write_5m_tokens = w5.toString()
      usage.cache_write_1h_tokens = w1.toString()
      return
    }
    if (
      usage.cache_write_tokens !== undefined &&
      !cacheWritePartitionMatches(
        usage.cache_write_tokens,
        usage.cache_write_5m_tokens,
        usage.cache_write_1h_tokens
      )
    ) {
      delete usage.cache_write_5m_tokens
      delete usage.cache_write_1h_tokens
    }
    return
  }

  if (
    !cacheWritePartitionMatches(
      usage.cache_write_tokens,
      usage.cache_write_5m_tokens,
      usage.cache_write_1h_tokens,
      usage.cache_write_12h_tokens
    )
  ) {
    delete usage.cache_write_5m_tokens
    delete usage.cache_write_1h_tokens
    delete usage.cache_write_12h_tokens
  }
}

export type SanitizedKernelUsage = {
  usage: Usage
  inputCharacters?: string
  estimatedInputTokens?: number
  outputBound?: number
}

export function sanitizeUsageForKernel(
  card: RateCard,
  rawUsage: RateUsageInputs
): SanitizedKernelUsage {
  const usage: Usage = {}
  for (const [key, raw] of Object.entries(rawUsage)) {
    if (!validUsageKeys.has(key)) continue
    const normalized = normalizeUsageValue(raw, key)
    if (normalized !== undefined) {
      usage[key as keyof Usage] = normalized
    }
  }

  const { dims: pricedDims, hasReasoning } = collectPricedDimensions(card)

  if (card.basis === 'PROVIDER_USAGE' && !card.formula) {
    const cliffDrivers = card.cliff?.driver ?? []
    if (
      usage.input_tokens === undefined &&
      (pricedDims.has('input_tokens') || cliffDrivers.includes('input_tokens'))
    ) {
      usage.input_tokens = '0'
    }
    if (
      usage.output_tokens === undefined &&
      (pricedDims.has('output_tokens') ||
        hasReasoning ||
        cliffDrivers.includes('output_tokens'))
    ) {
      usage.output_tokens = '0'
    }
    for (const driverDim of cliffDrivers) {
      if (
        driverDim === 'cache_write_tokens' ||
        driverDim === 'cache_write_5m_tokens' ||
        driverDim === 'cache_write_1h_tokens'
      ) {
        continue
      }
      if (usage[driverDim] === undefined) {
        usage[driverDim] = '0'
      }
    }
  }

  if (usage.reasoning_tokens !== undefined) {
    const reasoningBig = BigInt(usage.reasoning_tokens)
    const outputBig = BigInt(usage.output_tokens ?? '0')
    if (reasoningBig > outputBig) {
      usage.output_tokens = reasoningBig.toString()
    }
  }

  if (card.media_pricing === 'partitioned' && !card.formula) {
    let mediaIn = 0n
    for (const dim of mediaInputDimensions) {
      if (pricedDims.has(dim) && usage[dim] !== undefined) {
        mediaIn += BigInt(usage[dim]!)
      }
    }
    if (mediaIn > 0n && pricedDims.has('input_tokens')) {
      const curIn = BigInt(usage.input_tokens ?? '0')
      if (curIn < mediaIn) usage.input_tokens = mediaIn.toString()
    }
    let mediaOut = 0n
    for (const dim of mediaOutputDimensions) {
      if (pricedDims.has(dim) && usage[dim] !== undefined) {
        mediaOut += BigInt(usage[dim]!)
      }
    }
    if (mediaOut > 0n && (pricedDims.has('output_tokens') || hasReasoning)) {
      const reasoningBig = hasReasoning
        ? BigInt(usage.reasoning_tokens ?? '0')
        : 0n
      const minOut = mediaOut + reasoningBig
      const curOut = BigInt(usage.output_tokens ?? '0')
      if (curOut < minOut) usage.output_tokens = minOut.toString()
    }
  }

  reconcileCacheWriteUsage(usage, pricedDims)

  const inNum =
    usage.input_tokens !== undefined ? Number(usage.input_tokens) : undefined
  const outNum =
    usage.output_tokens !== undefined ? Number(usage.output_tokens) : undefined

  return {
    usage,
    ...(usage.characters !== undefined
      ? { inputCharacters: usage.characters }
      : {}),
    ...(inNum !== undefined && Number.isSafeInteger(inNum) && inNum > 0
      ? { estimatedInputTokens: inNum }
      : {}),
    ...(outNum !== undefined && Number.isSafeInteger(outNum) && outNum > 0
      ? { outputBound: outNum }
      : {}),
  }
}
