import { type AttrValue, type Dimension } from '@gateway/ai/values'
import {
  formatDecimalRational,
  parseRational,
  reduceRational,
  type Quantizer,
  type Rational,
  type TimeWindow,
} from '@gateway/kernel'
import {
  type PricingBasis,
  type PublicTimeWindowModifierView,
} from '@/api/marketplace'
import {
  currencyDecimalsFor,
  formatDisplayRateNumber,
  formatWithCurrencySymbol,
  parseRatePerMillionNumber,
  type CurrencyCatalog,
} from '@/lib/money'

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
  if (!mod.multiplier_numerator || !mod.multiplier_denominator)
    return '调价规则'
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
