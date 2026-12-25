import { type Dimension } from '@gateway/ai/values'
import { type PricingOperation } from '@/api/pricing'
import { operationModality } from '@/lib/pricing'
import {
  type ImageMatrixRow,
  type MediaMatrixRow,
} from './pricing-version-media-fields'

export type SimpleTextFieldsLike = {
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

export type ExtraRateRow = {
  id: string
  dimension: Dimension
  rate: string
}

export const EXTRA_SIMPLE_DIMENSIONS: readonly {
  readonly value: Dimension
  readonly label: string
}[] = [
  { value: 'requests', label: '请求次数 (requests)' },
  { value: 'web_search_calls', label: '联网搜索 (web_search_calls)' },
  {
    value: 'code_interpreter_sessions',
    label: '代码解释器 (code_interpreter_sessions)',
  },
  { value: 'file_search_calls', label: '文件搜索 (file_search_calls)' },
  { value: 'pages', label: '文档页数 (pages)' },
  { value: 'search_units', label: '检索单元 (search_units)' },
  {
    value: 'cache_write_12h_tokens',
    label: '12h 缓存写入 (cache_write_12h_tokens)',
  },
  { value: 'image_input_tokens', label: '图像输入 Token (image_input_tokens)' },
  { value: 'audio_input_tokens', label: '音频输入 Token (audio_input_tokens)' },
  { value: 'video_input_tokens', label: '视频输入 Token (video_input_tokens)' },
]

export function nextFormulaRowId(prefix: string): string {
  return `${prefix}_${Math.random().toString(36).slice(2, 9)}`
}

export type PricingEditorMode = 'simple' | 'cost_plus' | 'formula'

export type CustomExtractorRow = {
  id: string
  name: string
  source: 'request' | 'response'
  path: string
  defaultValue: string
  ceiling: string
}

export type FormulaFormState = {
  expr: string
  reserveExpr: string
  asyncCalibrate: boolean
  displayPrompt: string
  displayCompletion: string
  displayUnitLabel: string
  customExtractors: CustomExtractorRow[]
}

export type CostPlusFormState = {
  multiplier: string
  fixedFee: string
  minCharge: string
  asyncCalibrate: boolean
}

export type FormulaRecipe = {
  readonly id: string
  readonly label: string
  readonly description: string
  readonly expr: string
  readonly recommendedOperation?: PricingOperation
  readonly asyncCalibrate?: boolean
  readonly customExtractors?: readonly Omit<CustomExtractorRow, 'id'>[]
}

export const GUARDRAIL_CHECK_LABELS: Readonly<Record<string, string>> = {
  compile: '语法编译',
  non_negative: '非负校验',
  reserve_soundness: '预扣覆盖',
  reserve_coverage: '预扣覆盖',
  output_monotonicity: '输出单调性',
  margin_positive: '正毛利校验',
  margin: '毛利校验',
}

export function guardrailCheckLabel(id: string): string {
  return GUARDRAIL_CHECK_LABELS[id] ?? id
}

export function perTokenToPerMillionString(raw: string | null): string | null {
  if (!raw) return null
  const num = Number(raw)
  if (!Number.isFinite(num)) return null
  const perM = num * 1_000_000
  if (perM === 0) return '0'
  return perM.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')
}

export function detectFormulaOperationMismatch(
  expr: string,
  operation: PricingOperation
): { expected: PricingOperation; label: string; reason: string } | null {
  const mod = operationModality(operation)
  if (/\bvideo_(?:seconds|ms)\b/.test(expr) && mod !== 'video') {
    return {
      expected: 'videos',
      label: '视频生成 (videos)',
      reason:
        '公式引用了视频时长变量，但当前适用操作为非视频类型，试算样本将无法覆盖视频参数。',
    }
  }
  if (
    (/\bmegapixels\b/.test(expr) || /\bimages\b/.test(expr)) &&
    mod !== 'image'
  ) {
    return {
      expected: 'images',
      label: '图片生成 (images)',
      reason:
        '公式引用了图片/像素变量，但当前适用操作为非图片类型，试算样本将无法覆盖尺寸与画质参数。',
    }
  }
  if (/\b(?:audio_seconds|audio_ms|music_ms)\b/.test(expr) && mod !== 'audio') {
    return {
      expected: 'speech',
      label: '语音合成 (speech)',
      reason:
        '公式引用了音频时长变量，建议将适用操作切换为音频类型以匹配试算样本。',
    }
  }
  return null
}

export function hasSimpleFormRates(input: {
  operation: PricingOperation
  textFields: SimpleTextFieldsLike
  extraRates: readonly ExtraRateRow[]
  cliffEnabled: boolean
  imageBaseRate: string
  imageInputTokenRate: string
  imageOutputTokenRate: string
  imageMatrix: readonly ImageMatrixRow[]
  mediaBaseRate: string
  mediaMatrix: readonly MediaMatrixRow[]
}): boolean {
  const mod = operationModality(input.operation)
  if (mod === 'text') {
    const tf = input.textFields
    return Boolean(
      tf.textInput.trim() ||
      tf.textOutput.trim() ||
      tf.textCacheRead.trim() ||
      tf.textCacheWrite5m.trim() ||
      tf.textCacheWrite1h.trim() ||
      tf.textReasoning.trim() ||
      tf.searchUnitRate.trim() ||
      input.cliffEnabled ||
      input.extraRates.some((r) => r.rate.trim())
    )
  }
  if (mod === 'image') {
    return Boolean(
      input.imageBaseRate.trim() ||
      input.imageInputTokenRate.trim() ||
      input.imageOutputTokenRate.trim() ||
      input.imageMatrix.some((r) => r.rate.trim())
    )
  }
  return Boolean(
    input.mediaBaseRate.trim() || input.mediaMatrix.some((r) => r.rate.trim())
  )
}

export const FORMULA_RECIPES: readonly FormulaRecipe[] = [
  {
    id: 'text_cache',
    label: '文本 + 缓存',
    description: '标准 Token 线性计费含缓存读取折扣',
    recommendedOperation: '*',
    expr: 'input_cost = input_tokens / 1e6 * 2.0;\noutput_cost = output_tokens / 1e6 * 8.0;\ncache_cost = cached_input_tokens / 1e6 * 0.5;\ninput_cost + output_cost + cache_cost',
  },
  {
    id: 'long_context',
    label: '长上下文跳档',
    description: '总输入（含缓存）超 128K 自动切入高档单价',
    recommendedOperation: '*',
    expr: 'ctx_in = input_tokens + cached_input_tokens;\nin_rate = if(ctx_in > 128K, 3.0, 1.5);\nout_rate = if(ctx_in > 128K, 12.0, 6.0);\ninput_tokens / 1e6 * in_rate + output_tokens / 1e6 * out_rate',
  },
  {
    id: 'base_overage',
    label: '起步价 + 超额',
    description: '固定调用费叠加超额 Token 用量',
    recommendedOperation: '*',
    expr: 'base_fee = 0.002;\noverage = max(0, input_tokens - 1000) / 1e6 * 2.0 + output_tokens / 1e6 * 8.0;\nbase_fee + overage',
  },
  {
    id: 'image_mp',
    label: '像素面积计费',
    description: '按向上取整百万像素与画质计算单图费用',
    recommendedOperation: 'images',
    expr: 'mp = ceil(max(1, req.megapixels));\nunit = if(attrs.quality == "hd", 0.08, 0.04);\nmp * max(1, images) * unit',
  },
  {
    id: 'video_spec',
    label: '视频规格复合',
    description: '按秒数、分辨率与是否带音频复合计价，支持完成后按实校准',
    recommendedOperation: 'videos',
    expr: 'bill_sec = max(5, ceil(video_seconds));\nbase = if(attrs.resolution == "1080p", 0.15, 0.08);\naudio_mul = if(attrs.has_audio == true, 1.5, 1.0);\nbill_sec * base * audio_mul',
    asyncCalibrate: true,
  },
  {
    id: 'custom_compute',
    label: '自定义响应指标',
    description: '提取上游响应字段并设定安全预扣上限',
    recommendedOperation: '*',
    expr: 'compute_fee = custom.compute_seconds * 0.05;\ntoken_fee = input_tokens / 1e6 * 1.0 + output_tokens / 1e6 * 4.0;\ncompute_fee + token_fee',
    customExtractors: [
      {
        name: 'compute_seconds',
        source: 'response',
        path: 'usage.compute_seconds',
        defaultValue: '0',
        ceiling: '30',
      },
    ],
  },
]

export const FORMULA_VARIABLE_GROUPS: readonly {
  readonly title: string
  readonly items: readonly { readonly token: string; readonly hint: string }[]
}[] = [
  {
    title: 'Token 维度',
    items: [
      { token: 'input_tokens', hint: '输入 Token' },
      { token: 'output_tokens', hint: '输出 Token' },
      { token: 'cached_input_tokens', hint: '缓存命中' },
      { token: 'reasoning_tokens', hint: '思考 Token' },
      { token: 'cache_write_5m_tokens', hint: '5m 缓存写' },
      { token: 'cache_write_1h_tokens', hint: '1h 缓存写' },
    ],
  },
  {
    title: '多模态与请求指标（req.* 须带前缀）',
    items: [
      { token: 'images', hint: '图片张数' },
      { token: 'video_seconds', hint: '视频秒数' },
      { token: 'audio_seconds', hint: '音频秒数' },
      { token: 'characters', hint: '字符数' },
      { token: 'requests', hint: '请求数' },
      { token: 'search_units', hint: '检索单元' },
      { token: 'req.megapixels', hint: '百万像素（请求指标）' },
      { token: 'req.steps', hint: '采样步数（请求指标）' },
      { token: 'req.documents', hint: '文档数（请求指标）' },
      { token: 'req.fps', hint: '帧率（请求指标）' },
      { token: 'req.width', hint: '宽度像素' },
      { token: 'req.height', hint: '高度像素' },
    ],
  },
  {
    title: '成本、属性与上下文',
    items: [
      { token: 'supplier_cost', hint: '上游基准成本（仅客户侧）' },
      { token: 'attrs.quality', hint: '画质属性' },
      { token: 'attrs.resolution', hint: '分辨率' },
      { token: 'attrs.size', hint: '图片尺寸' },
      { token: 'attrs.has_audio', hint: '是否带音频（布尔）' },
      { token: 'ctx.service_tier', hint: '服务等级' },
      { token: 'ctx.execution_mode', hint: '执行模式 (SYNC/BATCH)' },
    ],
  },
  {
    title: '内置函数（共 8 个）',
    items: [
      { token: 'if(attrs.quality == "hd", 0.08, 0.04)', hint: '条件分支' },
      {
        token: 'in(attrs.resolution, "1080p", "4k")',
        hint: '枚举匹配（返回布尔）',
      },
      { token: 'max(0, x)', hint: '最大值' },
      { token: 'min(a, b)', hint: '最小值' },
      { token: 'ceil(x)', hint: '向上取整' },
      { token: 'floor(x)', hint: '向下取整' },
      { token: 'ceil_step(video_seconds, 5)', hint: '按正常量步长进位' },
      { token: 'clamp(x, 0.001, 10)', hint: '区间限幅' },
    ],
  },
]
