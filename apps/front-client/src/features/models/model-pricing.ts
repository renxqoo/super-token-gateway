import { type AttrValue, type Dimension } from '@gateway/ai/values'
import {
  addRational,
  ceilRational,
  compareRational,
  formatDecimalRational,
  multiplyRational,
  parseDecimalToRational,
  parseRational,
  perMillionRateToAtomRational,
  perUnitRateToAtomRational,
  quantizeQuantity,
  reduceRational,
  UNIT_RATIONAL,
  ZERO_RATIONAL,
  type CurrencyDecimalsMap,
  type ExactRational,
  type MatrixEntry,
  type ProgressiveBand,
  type Quantizer,
  type Rational,
  type SettlementCurrency,
  type TimeWindow,
} from '@gateway/kernel'
import {
  type MarketplaceDisplayRates,
  type MarketplaceModel,
  type MarketplaceModelPricing,
  type PricingBasis,
  type PublicRateCardView,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import {
  currencyDecimalsFor,
  formatCurrencyAtoms,
  formatDisplayRateNumber,
  formatPerMillionRate,
  formatPerUnitRate,
  formatWithCurrencySymbol,
  parseRatePerMillionNumber,
  toCurrencyMap,
  type CurrencyCatalog,
} from '@/lib/money'

export type RateUsageInputs = Partial<
  Record<Dimension | 'reasoning_tokens', string>
>

export const dimensionLabels: Record<Dimension | 'reasoning_tokens', string> = {
  input_tokens: '输入 Token',
  output_tokens: '输出 Token',
  cached_input_tokens: '缓存读取',
  cache_write_tokens: '缓存写入',
  cache_write_5m_tokens: '缓存写入 (5m)',
  cache_write_1h_tokens: '缓存写入 (1h)',
  cache_write_12h_tokens: '缓存写入 (12h)',
  image_input_tokens: '图像输入 Token',
  image_output_tokens: '图像输出 Token',
  audio_input_tokens: '音频输入 Token',
  audio_output_tokens: '音频输出 Token',
  video_input_tokens: '视频输入 Token',
  reasoning_tokens: '推理 Token',
  requests: '单次请求',
  images: '图像数量',
  audio_ms: '音频时长 (ms)',
  music_ms: '音乐时长 (ms)',
  video_ms: '视频时长 (ms)',
  audio_seconds: '音频时长 (秒)',
  video_seconds: '视频时长 (秒)',
  characters: '输入字符数',
  web_search_calls: '联网搜索',
  code_interpreter_sessions: '代码解释器',
  file_search_calls: '文件检索',
  search_units: '搜索单位',
  pages: '文档页数',
}

export const operationLabels: Record<string, string> = {
  '*': '通用 (*)',
  chat: '文本对话 (chat)',
  responses: 'Responses API',
  messages: 'Messages API',
  gemini: 'Gemini API',
  completions: '文本补全',
  images: '图像生成 (images)',
  image_edits: '图像编辑 (image_edits)',
  videos: '视频生成 (videos)',
  speech: '语音合成 (speech)',
  transcription: '语音转写 (transcription)',
  translation: '语音翻译 (translation)',
  music: '音乐生成 (music)',
  embeddings: '向量嵌入 (embeddings)',
  rerank: '重排 (rerank)',
  moderations: '内容审核',
  files: '文件处理',
  batches: '批处理',
}

export const attrKeyLabels: Record<string, string> = {
  size: '尺寸',
  quality: '画质',
  background: '背景',
  style: '风格',
  resolution: '分辨率',
  mode: '模式',
  aspect_ratio: '画幅',
  has_audio: '音频',
  response_format: '返回格式',
  voice: '音色',
}

export const basisLabels: Record<PricingBasis, string> = {
  PROVIDER_USAGE: '按实际用量',
  INPUT_CHARACTERS: '按输入字符',
  REQUEST_COMPLETION: '按完成次数',
}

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

const weekdayLabels = ['周日', '周一', '周二', '周三', '周四', '周五', '周六']

export function isPerMillionDimension(dimension: string): boolean {
  return (
    dimension.endsWith('_tokens') ||
    dimension === 'reasoning_tokens' ||
    dimension === 'characters'
  )
}

export function isDecimalUsageDimension(dimension: string): boolean {
  return dimension === 'audio_seconds' || dimension === 'video_seconds'
}

export function dimensionUnitSuffix(dimension: string): string {
  if (isPerMillionDimension(dimension)) return '1M'
  if (dimension === 'images') return '张'
  if (dimension === 'video_seconds' || dimension === 'audio_seconds') {
    return '秒'
  }
  if (
    dimension === 'audio_ms' ||
    dimension === 'video_ms' ||
    dimension === 'music_ms'
  ) {
    return 'ms'
  }
  if (dimension === 'pages') return '页'
  if (
    dimension === 'requests' ||
    dimension === 'web_search_calls' ||
    dimension === 'code_interpreter_sessions' ||
    dimension === 'file_search_calls' ||
    dimension === 'search_units'
  ) {
    return '次'
  }
  return '单位'
}

export function dimensionLabel(dimension: string): string {
  return Object.hasOwn(dimensionLabels, dimension)
    ? dimensionLabels[dimension as Dimension | 'reasoning_tokens']
    : dimension
}

export function operationLabel(operation: string): string {
  return Object.hasOwn(operationLabels, operation)
    ? operationLabels[operation]!
    : operation
}

export function attrKeyLabel(key: string): string {
  return Object.hasOwn(attrKeyLabels, key) ? attrKeyLabels[key]! : key
}

export function formatAttrValue(key: string, value: AttrValue): string {
  if (key === 'has_audio' && typeof value === 'boolean') {
    return value ? '带音频' : '静音'
  }
  if (typeof value === 'boolean') return value ? '是' : '否'
  return String(value)
}

export function formatMatrixMatchLabel(
  match: Record<string, AttrValue>
): string {
  const entries = Object.entries(match)
  if (entries.length === 0) return '默认规格'
  return entries
    .map(([key, value]) => {
      if (key === 'has_audio' && typeof value === 'boolean') {
        return formatAttrValue(key, value)
      }
      return `${attrKeyLabel(key)}: ${formatAttrValue(key, value)}`
    })
    .join(' · ')
}

export function formatQuantizer(
  quantizer: Quantizer | undefined,
  dimension?: string
): string | null {
  if (!quantizer) return null
  const parts: string[] = []
  const unit = dimension ? dimensionUnitSuffix(dimension) : ''
  const unitText = unit && unit !== '1M' && unit !== '单位' ? unit : ''
  if (quantizer.min_units) parts.push(`起算 ${quantizer.min_units}${unitText}`)
  if (quantizer.step) parts.push(`步长 ${quantizer.step}${unitText}`)
  return parts.length > 0 ? parts.join(' · ') : null
}

function formatMinuteOfDay(minute: number): string {
  const clamped = Math.max(0, Math.min(1440, Math.trunc(minute)))
  const hh = Math.floor(clamped / 60)
  const mm = clamped % 60
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`
}

export function formatTimeWindow(tw: TimeWindow): string {
  const days = tw.days_of_week
  let dayPrefix = '每天'
  if (days && days.length > 0 && days.length < 7) {
    const sorted = [...new Set(days)].sort((a, b) => a - b)
    if (sorted.join(',') === '1,2,3,4,5') {
      dayPrefix = '工作日'
    } else if (sorted.join(',') === '0,6') {
      dayPrefix = '周末'
    } else {
      dayPrefix = sorted.map((d) => weekdayLabels[d] ?? String(d)).join('、')
    }
  }
  return `${dayPrefix} ${formatMinuteOfDay(tw.start_minute)}–${formatMinuteOfDay(tw.end_minute)} (${tw.timezone})`
}

export function formatModifierMultiplier(
  mod: Pick<
    PublicTimeWindowModifierView,
    'kind' | 'multiplier_numerator' | 'multiplier_denominator'
  >
): string {
  if (mod.kind === 'EXACT_RATE_CARD') return '专用价卡'
  if (!mod.multiplier_numerator || !mod.multiplier_denominator) return '调价规则'
  const num = Number(mod.multiplier_numerator)
  const den = Number(mod.multiplier_denominator)
  if (!Number.isFinite(num) || !Number.isFinite(den) || den <= 0) {
    return `${mod.multiplier_numerator}/${mod.multiplier_denominator}x`
  }
  const ratio = num / den
  const ratioText = Number(ratio.toFixed(4)).toString()
  if (ratio > 0 && ratio < 1) {
    const discountFold = Number((ratio * 10).toFixed(2)).toString()
    return `${ratioText}x（${discountFold} 折）`
  }
  if (ratio > 1) {
    const pct = Number(((ratio - 1) * 100).toFixed(1)).toString()
    return `${ratioText}x（上浮 ${pct}%）`
  }
  return `${ratioText}x`
}

export function isDiscountModifier(
  mod: Pick<
    PublicTimeWindowModifierView,
    'kind' | 'multiplier_numerator' | 'multiplier_denominator'
  >
): boolean {
  if (mod.kind === 'EXACT_RATE_CARD') return true
  if (!mod.multiplier_numerator || !mod.multiplier_denominator) return false
  try {
    return (
      BigInt(mod.multiplier_numerator) < BigInt(mod.multiplier_denominator)
    )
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

export function formatAtomRationalRate(
  rate: Rational,
  dimension: string,
  currency: string,
  currencies?: CurrencyCatalog
): string {
  const decimals = currencyDecimalsFor(currency, currencies)
  const scale = 10n ** BigInt(decimals)
  const unitScale = isPerMillionDimension(dimension) ? 1_000_000n : 1n
  const parsed = parseRational(rate)
  const reduced = reduceRational(
    parsed.numerator * unitScale,
    parsed.denominator * scale
  )
  const exactDecimal = formatDecimalRational(reduced)
  const numeric = parseRatePerMillionNumber(exactDecimal)
  const formattedNumber =
    numeric !== null ? formatDisplayRateNumber(numeric) : exactDecimal
  return formatWithCurrencySymbol(formattedNumber, currency, {
    catalog: currencies,
    unitSuffix: dimensionUnitSuffix(dimension),
  })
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

export function getSummaryRateItems(
  model: MarketplaceModel,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog
): {
  items: SummaryRateItem[]
  primarySortPrice: number
  displayCurrency: string
  fxApplied: boolean
} {
  const pricing = model.pricing
  if (!pricing) {
    return {
      items: [],
      primarySortPrice: Number.POSITIVE_INFINITY,
      displayCurrency: orgCurrency,
      fxApplied: false,
    }
  }
  const cr = pricing.customer_rates
  const displayCurrency = cr?.currency ?? pricing.display_currency ?? orgCurrency
  const fxApplied = Boolean(cr?.fx_applied)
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
  }
}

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
  breakdown: CostBreakdownItem[]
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
  let activeRates = baseRates
  let activeReasoningRate = baseReasoningRate

  if (card.pricing_spec.cliff) {
    let driverSum = 0n
    for (const dim of card.pricing_spec.cliff.driver) {
      const qty = parseUsageQuantity(usage[dim], dim)
      driverSum += qty.numerator / qty.denominator
    }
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
      activeRates = { ...baseRates, ...tier.rates }
      activeReasoningRate = tier.reasoning_rate ?? baseReasoningRate
    }
  }

  const fx = input.fxAtomRatio ?? null
  const currency = fx && input.outputCurrency ? input.outputCurrency : card.currency
  const modMultiplier = input.multiplier
    ? parseRational(input.multiplier)
    : UNIT_RATIONAL

  const scaleToDisplay = (r: ExactRational) =>
    fx ? multiplyRational(r, fx) : r

  let totalRational = ZERO_RATIONAL
  const breakdown: CostBreakdownItem[] = []

  const dims = getRateCardInputDimensions(card, input.matrixIndex ?? null)
  for (const dim of dims) {
    const rawQty = parseUsageQuantity(usage[dim], dim)
    if (rawQty.numerator === 0n) continue

    if (dim === 'reasoning_tokens') {
      if (!activeReasoningRate) continue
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
        formatted: formatCurrencyAtoms(atoms, currency, { catalog: currencies }),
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

    const progBands = card.pricing_spec.progressive?.[dim]
    let dimCost: ExactRational
    if (progBands && !card.pricing_spec.cliff) {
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

  const scaleBound = (raw: string | undefined): bigint | null => {
    if (!raw) return null
    const base = BigInt(raw)
    if (!fx) return base
    return ceilRational(multiplyRational({ numerator: base, denominator: 1n }, fx))
  }
  const minAtoms = scaleBound(minChargeRaw)
  const maxAtoms = scaleBound(maxChargeRaw)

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
