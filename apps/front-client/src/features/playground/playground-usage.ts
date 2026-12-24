import { type PlaygroundOperation } from '@gateway/ai/values'
import { type SettlementCurrency } from '@gateway/kernel'
import { type MarketplaceModel } from '@/api/marketplace'
import { type CurrencyCatalog } from '@/lib/money'
import { sortRateCards } from '@/features/models/model-pricing'
import {
  deriveCardFxAtomRatio,
  estimateRateCardCost,
} from '@/features/models/model-pricing-estimate'

export type PlaygroundUsage = {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  reasoningTokens?: number
  cacheReadTokens?: number
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  return value as Record<string, unknown>
}

function asNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value
  }
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    const parsed = Number(value.trim())
    if (Number.isSafeInteger(parsed)) return parsed
  }
  return undefined
}

function mergeUsage(
  base: PlaygroundUsage,
  patch: PlaygroundUsage
): PlaygroundUsage {
  return {
    ...(base.inputTokens !== undefined
      ? { inputTokens: base.inputTokens }
      : {}),
    ...(patch.inputTokens !== undefined
      ? { inputTokens: patch.inputTokens }
      : {}),
    ...(base.outputTokens !== undefined
      ? { outputTokens: base.outputTokens }
      : {}),
    ...(patch.outputTokens !== undefined
      ? { outputTokens: patch.outputTokens }
      : {}),
    ...(base.totalTokens !== undefined
      ? { totalTokens: base.totalTokens }
      : {}),
    ...(patch.totalTokens !== undefined
      ? { totalTokens: patch.totalTokens }
      : {}),
    ...(base.reasoningTokens !== undefined
      ? { reasoningTokens: base.reasoningTokens }
      : {}),
    ...(patch.reasoningTokens !== undefined
      ? { reasoningTokens: patch.reasoningTokens }
      : {}),
    ...(base.cacheReadTokens !== undefined
      ? { cacheReadTokens: base.cacheReadTokens }
      : {}),
    ...(patch.cacheReadTokens !== undefined
      ? { cacheReadTokens: patch.cacheReadTokens }
      : {}),
  }
}

function parseSingleObjectUsage(
  operation: PlaygroundOperation,
  obj: Record<string, unknown>
): PlaygroundUsage {
  if (operation === 'gemini') {
    const meta = asRecord(obj.usageMetadata)
    if (!meta) return {}
    const inputTokens = asNumber(meta.promptTokenCount)
    const outputTokens = asNumber(meta.candidatesTokenCount)
    const totalTokens = asNumber(meta.totalTokenCount)
    const reasoningTokens = asNumber(meta.thoughtsTokenCount)
    const cacheReadTokens = asNumber(meta.cachedContentTokenCount)
    return {
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(totalTokens !== undefined ? { totalTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    }
  }

  if (operation === 'messages') {
    const directUsage = asRecord(obj.usage)
    const messageUsage = asRecord(asRecord(obj.message)?.usage)
    const merged: PlaygroundUsage = {}
    for (const source of [messageUsage, directUsage]) {
      if (!source) continue
      const inputTokens = asNumber(source.input_tokens)
      const outputTokens = asNumber(source.output_tokens)
      const cacheReadTokens = asNumber(source.cache_read_input_tokens)
      if (inputTokens !== undefined) merged.inputTokens = inputTokens
      if (outputTokens !== undefined) merged.outputTokens = outputTokens
      if (cacheReadTokens !== undefined)
        merged.cacheReadTokens = cacheReadTokens
    }
    return merged
  }

  if (operation === 'responses') {
    const completedUsage = asRecord(asRecord(obj.response)?.usage)
    const usage = completedUsage ?? asRecord(obj.usage)
    if (!usage) return {}
    const inputTokens = asNumber(usage.input_tokens ?? usage.prompt_tokens)
    const outputTokens = asNumber(
      usage.output_tokens ?? usage.completion_tokens
    )
    const totalTokens = asNumber(usage.total_tokens)
    const reasoningTokens = asNumber(
      asRecord(usage.output_tokens_details)?.reasoning_tokens
    )
    const cacheReadTokens = asNumber(
      asRecord(usage.input_tokens_details)?.cached_tokens
    )
    return {
      ...(inputTokens !== undefined ? { inputTokens } : {}),
      ...(outputTokens !== undefined ? { outputTokens } : {}),
      ...(totalTokens !== undefined ? { totalTokens } : {}),
      ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
      ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    }
  }

  const usage = asRecord(obj.usage)
  if (!usage) return {}
  const inputTokens = asNumber(usage.prompt_tokens ?? usage.input_tokens)
  const outputTokens = asNumber(usage.completion_tokens ?? usage.output_tokens)
  const totalTokens = asNumber(usage.total_tokens)
  const reasoningTokens = asNumber(
    asRecord(usage.completion_tokens_details)?.reasoning_tokens
  )
  const cacheReadTokens = asNumber(
    asRecord(usage.prompt_tokens_details)?.cached_tokens
  )
  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
  }
}

export function extractPlaygroundUsage(
  operation: PlaygroundOperation,
  raw: unknown
): PlaygroundUsage | undefined {
  const items = Array.isArray(raw) ? raw : [raw]
  let acc: PlaygroundUsage = {}
  for (const item of items) {
    const rec = asRecord(item)
    if (!rec) continue
    const patch = parseSingleObjectUsage(operation, rec)
    acc = mergeUsage(acc, patch)
  }
  if (
    acc.inputTokens === undefined &&
    acc.outputTokens === undefined &&
    acc.totalTokens === undefined
  ) {
    return undefined
  }
  if (
    acc.totalTokens === undefined &&
    acc.inputTokens !== undefined &&
    acc.outputTokens !== undefined
  ) {
    acc.totalTokens = acc.inputTokens + acc.outputTokens
  }
  return acc
}

export function formatPlaygroundUsageBadge(usage: PlaygroundUsage): string {
  const parts: string[] = []
  if (usage.inputTokens !== undefined) {
    parts.push(`输入 ${usage.inputTokens.toLocaleString('zh-CN')}`)
  }
  if (usage.outputTokens !== undefined) {
    parts.push(`输出 ${usage.outputTokens.toLocaleString('zh-CN')}`)
  }
  if (parts.length === 0 && usage.totalTokens !== undefined) {
    parts.push(`总计 ${usage.totalTokens.toLocaleString('zh-CN')}`)
  }
  if (usage.reasoningTokens !== undefined && usage.reasoningTokens > 0) {
    parts.push(`推理 ${usage.reasoningTokens.toLocaleString('zh-CN')}`)
  }
  return `Token ${parts.join(' / ')}`
}

export function estimatePlaygroundUsageCost(
  model: MarketplaceModel | undefined,
  operation: PlaygroundOperation,
  usage: PlaygroundUsage | undefined,
  orgCurrency: SettlementCurrency,
  currencies?: CurrencyCatalog
): string | undefined {
  if (!model?.pricing || !usage) return undefined
  if (usage.inputTokens === undefined && usage.outputTokens === undefined) {
    return undefined
  }
  const sorted = sortRateCards(model.pricing.rate_cards, orgCurrency)
  const card =
    sorted.find((item) => item.operation === operation) ??
    sorted.find((item) => item.operation === '*') ??
    sorted[0]
  if (!card) return undefined

  const fxAtomRatio = deriveCardFxAtomRatio(
    card,
    model.pricing.customer_rates,
    orgCurrency,
    currencies
  )
  const result = estimateRateCardCost({
    card,
    usage: {
      input_tokens: String(usage.inputTokens ?? 0),
      output_tokens: String(usage.outputTokens ?? 0),
      ...(usage.cacheReadTokens !== undefined
        ? { cache_read_tokens: String(usage.cacheReadTokens) }
        : {}),
      ...(usage.reasoningTokens !== undefined
        ? { reasoning_tokens: String(usage.reasoningTokens) }
        : {}),
    },
    matrixIndex: card.pricing_spec.matrix?.length ? 0 : null,
    multiplier: null,
    fxAtomRatio,
    outputCurrency: fxAtomRatio ? orgCurrency : card.currency,
    currencies,
  })
  if (result.formulaUnavailableReason) return undefined
  return result.formattedTotal
}
