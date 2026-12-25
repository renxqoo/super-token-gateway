import {
  type PlaygroundTurn,
  type PlaygroundUsage,
} from '@gateway/ai/playground'
import { type PlaygroundOperation } from '@gateway/ai/values'
import { type OptionalRoutingSuffix } from '@gateway/console-ui/lib/playground-utils'
import { type MarketplaceModel } from '@/api/marketplace'

export type RoutingSuffix = OptionalRoutingSuffix

export type MessageTurn = PlaygroundTurn & {
  reasoning?: string
  usage?: PlaygroundUsage
  cost?: string
  costEstimated?: boolean
  latencyMs?: number
  ttftMs?: number
  routedModel?: string
  requestId?: string
}

export type RunResult = {
  output: string
  reasoning: string
  imageUrls?: string[]
  audioUrl?: string | null
  latencyMs?: number
  ttftMs?: number
  routedModel?: string
  requestId?: string
  cost?: string
  costEstimated?: boolean
  usage?: PlaygroundUsage
  error?: string
  running: boolean
}

export type SingleRunOutcome = {
  text: string
  reasoning: string
  latencyMs?: number
  ttftMs?: number
  routedModel?: string
  requestId?: string
  cost?: string
  costEstimated?: boolean
  usage?: PlaygroundUsage
}

export const EMPTY_RUN_RESULT: RunResult = {
  output: '',
  reasoning: '',
  running: false,
}

export function buildAssistantTurn(outcome: SingleRunOutcome): MessageTurn {
  return {
    role: 'assistant',
    content: outcome.text,
    ...(outcome.reasoning ? { reasoning: outcome.reasoning } : {}),
    ...(outcome.usage ? { usage: outcome.usage } : {}),
    ...(outcome.cost ? { cost: outcome.cost } : {}),
    ...(outcome.costEstimated ? { costEstimated: true } : {}),
    ...(outcome.latencyMs !== undefined
      ? { latencyMs: outcome.latencyMs }
      : {}),
    ...(outcome.ttftMs !== undefined ? { ttftMs: outcome.ttftMs } : {}),
    ...(outcome.routedModel ? { routedModel: outcome.routedModel } : {}),
    ...(outcome.requestId ? { requestId: outcome.requestId } : {}),
  }
}

export function validatePlaygroundRun({
  orgId,
  scopeLabel,
  apiKey,
  targetModel,
  compareMode,
  targetModelB,
  userPrompt,
}: {
  orgId: string | null
  scopeLabel: string
  apiKey: string
  targetModel: string
  compareMode?: boolean
  targetModelB?: string
  userPrompt: string
}): string | null {
  if (!orgId) return `当前没有可用的${scopeLabel}工作空间`
  if (!apiKey.trim()) {
    return `请先填写属于当前${scopeLabel}的 API Key（sk_live_...）`
  }
  if (!targetModel.trim()) return '请选择或填写已发布定价的模型'
  if (compareMode && !targetModelB?.trim()) {
    return '请选择或填写用于对比的模型 B'
  }
  if (!userPrompt.trim()) return '请输入提示词'
  return null
}

const capabilityForOperation: Record<PlaygroundOperation, string> = {
  chat: 'text',
  responses: 'text',
  messages: 'text',
  gemini: 'text',
  images: 'image',
  videos: 'video',
  speech: 'audio',
  music: 'music',
  embeddings: 'embedding',
  rerank: 'rerank',
}

export function isModelPriced(model: MarketplaceModel): boolean {
  return Boolean(
    model.pricing &&
    (model.pricing.rate_cards.length > 0 ||
      model.pricing.customer_rates !== null)
  )
}

export function playgroundModels(
  models: MarketplaceModel[],
  protocol: PlaygroundOperation,
  selectedA: string | undefined,
  modelB: string
) {
  const requiredCap = capabilityForOperation[protocol]
  const compatible = models.filter(
    (item) =>
      item.capabilities.length === 0 || item.capabilities.includes(requiredCap)
  )
  const others = models.filter((item) => !compatible.includes(item))
  const pricedCompatible = compatible.filter(isModelPriced)
  const unpricedCompatible = compatible.filter((item) => !isModelPriced(item))
  const pricedOthers = others.filter(isModelPriced)
  const unpricedOthers = others.filter((item) => !isModelPriced(item))
  const options =
    compatible.length === 0
      ? [
          ...models.filter(isModelPriced),
          ...models.filter((item) => !isModelPriced(item)),
        ]
      : [
          ...pricedCompatible,
          ...unpricedCompatible,
          ...pricedOthers,
          ...unpricedOthers,
        ]
  const defaultA =
    pricedCompatible[0]?.public_id ?? pricedOthers[0]?.public_id ?? ''
  const modelA = selectedA ?? defaultA
  const targetA = modelA.trim() || defaultA
  const defaultB =
    pricedCompatible.find((item) => item.public_id !== targetA)?.public_id ??
    pricedOthers.find((item) => item.public_id !== targetA)?.public_id ??
    defaultA
  const targetB = modelB.trim() || defaultB || targetA
  return { options, modelA, defaultA, defaultB, targetA, targetB }
}
