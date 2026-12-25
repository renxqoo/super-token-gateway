import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { catalogApi, channelsApi, opsApi, pricingApi } from '@/api'
import { type AttrValue, type Operation, type Usage } from '@gateway/ai/values'
import {
  localInputToIso,
  nowLocalInput,
} from '@gateway/console-ui/lib/datetime'
import { type ExecutionMode } from '@gateway/kernel'
import {
  type SimulatePricingInput,
  type SimulatePricingResponse,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { operationModality } from '@/lib/pricing'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'

export const SIMULATOR_NONE_VALUE = '__none__'

export function buildLocalPresetDateTime(
  hour: number,
  minute = 0,
  now: Date = new Date()
): string {
  const year = now.getFullYear()
  const month = String(now.getMonth() + 1).padStart(2, '0')
  const day = String(now.getDate()).padStart(2, '0')
  const hh = String(hour).padStart(2, '0')
  const mm = String(minute).padStart(2, '0')
  return `${year}-${month}-${day}T${hh}:${mm}:00`
}

function parseKeyValueMetrics(raw: string): Record<string, string> | undefined {
  const out: Record<string, string> = {}
  for (const segment of raw.split(/[\n,;]+/)) {
    const trimmed = segment.trim()
    if (!trimmed) continue
    const eq = trimmed.indexOf('=')
    if (eq <= 0) continue
    const k = trimmed.slice(0, eq).trim()
    const v = trimmed.slice(eq + 1).trim()
    if (k && v) out[k] = v
  }
  return Object.keys(out).length > 0 ? out : undefined
}

function parseOptionalPositiveNumber(raw: string): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  return Number.isFinite(num) && num >= 0 ? num : undefined
}

export type SimulatorUsageFieldsState = {
  inputTokens: string
  outputTokens: string
  cachedTokens: string
  reasoningTokens: string
  cacheWrite5mTokens: string
  cacheWrite1hTokens: string
  searchUnits: string
  pagesCount: string
  requestsCount: string
  imagesCount: string
  videoSeconds: string
  audioSeconds: string
  musicMs: string
  characters: string
  attrSize: string
  attrQuality: string
  attrResolution: string
  attrHasAudio: 'any' | 'true' | 'false'
  reqMetricsText: string
  customMetricsText: string
}

export function usePricingSimulator() {
  const { currencies, registry } = useCurrencies()
  const platformDefaultCurrency = usePlatformDefaultCurrency('CNY')

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const orgsQuery = useQuery({
    queryKey: ['admin-orgs-selector', ''],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
    staleTime: 30_000,
  })
  const channelsQuery = useQuery({
    queryKey: ['admin-channels'],
    queryFn: () => channelsApi.list(),
  })

  const models = useMemo(
    () => modelsQuery.data?.items ?? [],
    [modelsQuery.data?.items]
  )
  const orgs = useMemo(
    () => orgsQuery.data?.items ?? [],
    [orgsQuery.data?.items]
  )
  const channels = useMemo(
    () => channelsQuery.data?.items ?? [],
    [channelsQuery.data?.items]
  )

  const [modelPublicId, setModelPublicId] = useState('')
  const [operation, setOperation] = useState<Operation>('chat')
  const [currencyOverride, setCurrencyOverride] = useState<string | null>(null)
  const currency =
    currencyOverride ??
    (currencies.some((c) => c.code === platformDefaultCurrency)
      ? platformDefaultCurrency
      : (currencies[0]?.code ?? 'USD'))
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('SYNC')
  const [ratedAtLocal, setRatedAtLocal] = useState(() => nowLocalInput())
  const [timePreset, setTimePreset] = useState<
    'now' | 'peak' | 'offpeak' | 'custom'
  >('now')
  const [orgId, setOrgId] = useState(SIMULATOR_NONE_VALUE)
  const [channelId, setChannelId] = useState(SIMULATOR_NONE_VALUE)

  const [usageFields, setUsageFields] = useState<SimulatorUsageFieldsState>({
    inputTokens: '100000',
    outputTokens: '25000',
    cachedTokens: '',
    reasoningTokens: '',
    cacheWrite5mTokens: '',
    cacheWrite1hTokens: '',
    searchUnits: '1',
    pagesCount: '',
    requestsCount: '',
    imagesCount: '1',
    videoSeconds: '5',
    audioSeconds: '60',
    musicMs: '30000',
    characters: '10000',
    attrSize: '1024x1024',
    attrQuality: 'high',
    attrResolution: '1080p',
    attrHasAudio: 'true',
    reqMetricsText: '',
    customMetricsText: '',
  })

  const [formulaExtrasOpen, setFormulaExtrasOpen] = useState(false)
  const [result, setResult] = useState<SimulatePricingResponse | null>(null)
  const [error, setError] = useState<string | null>(null)

  const effectiveModel = modelPublicId || models[0]?.public_id || ''
  const modality = operationModality(operation)

  const mutation = useMutation({
    mutationFn: () => {
      if (!effectiveModel) throw new Error('请选择或输入要试算的模型 ID')
      const usage: Usage = {}
      const attrs: Record<string, AttrValue> = {}
      let durationSeconds:
        { audio_seconds?: string; video_seconds?: string } | undefined
      let topPages: number | undefined
      let topSearchUnits: number | undefined

      if (modality === 'text') {
        if (usageFields.inputTokens.trim()) {
          usage.input_tokens = usageFields.inputTokens.trim()
        }
        if (usageFields.outputTokens.trim()) {
          usage.output_tokens = usageFields.outputTokens.trim()
        }
        if (usageFields.cachedTokens.trim()) {
          usage.cached_input_tokens = usageFields.cachedTokens.trim()
        }
        if (usageFields.reasoningTokens.trim()) {
          usage.reasoning_tokens = usageFields.reasoningTokens.trim()
        }
        if (usageFields.cacheWrite5mTokens.trim()) {
          usage.cache_write_5m_tokens = usageFields.cacheWrite5mTokens.trim()
        }
        if (usageFields.cacheWrite1hTokens.trim()) {
          usage.cache_write_1h_tokens = usageFields.cacheWrite1hTokens.trim()
        }
        if (operation === 'rerank' && usageFields.searchUnits.trim()) {
          usage.search_units = usageFields.searchUnits.trim()
          topSearchUnits = parseOptionalPositiveNumber(usageFields.searchUnits)
        }
        if (usageFields.pagesCount.trim()) {
          usage.pages = usageFields.pagesCount.trim()
          topPages = parseOptionalPositiveNumber(usageFields.pagesCount)
        }
        if (usageFields.requestsCount.trim()) {
          usage.requests = usageFields.requestsCount.trim()
        }
      } else if (modality === 'image') {
        if (usageFields.imagesCount.trim()) {
          usage.images = usageFields.imagesCount.trim()
        }
        if (usageFields.attrSize.trim())
          attrs.size = usageFields.attrSize.trim()
        if (usageFields.attrQuality.trim()) {
          attrs.quality = usageFields.attrQuality.trim()
        }
      } else if (modality === 'video') {
        if (usageFields.videoSeconds.trim()) {
          usage.video_seconds = usageFields.videoSeconds.trim()
          durationSeconds = { video_seconds: usageFields.videoSeconds.trim() }
        }
        if (usageFields.attrResolution.trim()) {
          attrs.resolution = usageFields.attrResolution.trim()
        }
        if (usageFields.attrHasAudio === 'true') attrs.has_audio = true
        if (usageFields.attrHasAudio === 'false') attrs.has_audio = false
      } else {
        if (operation === 'speech' && usageFields.characters.trim()) {
          usage.characters = usageFields.characters.trim()
        }
        if (operation === 'music' && usageFields.musicMs.trim()) {
          usage.music_ms = usageFields.musicMs.trim()
        }
        if (usageFields.audioSeconds.trim()) {
          usage.audio_seconds = usageFields.audioSeconds.trim()
          durationSeconds = { audio_seconds: usageFields.audioSeconds.trim() }
        }
      }

      const requestMetrics = parseKeyValueMetrics(usageFields.reqMetricsText)
      const customMetrics = parseKeyValueMetrics(usageFields.customMetricsText)
      const ratedAtIso = localInputToIso(ratedAtLocal)
      const payload: SimulatePricingInput = {
        model: effectiveModel,
        operation,
        currency,
        execution_mode: executionMode,
        ...(ratedAtIso ? { rated_at: ratedAtIso } : {}),
        ...(orgId !== SIMULATOR_NONE_VALUE ? { organization_id: orgId } : {}),
        ...(channelId !== SIMULATOR_NONE_VALUE
          ? { channel_id: channelId }
          : {}),
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        usage,
        ...(operation === 'speech' && usageFields.characters.trim()
          ? { input_characters: usageFields.characters.trim() }
          : {}),
        ...(topPages !== undefined ? { pages: topPages } : {}),
        ...(topSearchUnits !== undefined
          ? { search_units: topSearchUnits }
          : {}),
        ...(durationSeconds ? { duration_seconds: durationSeconds } : {}),
        ...(requestMetrics ? { request_metrics: requestMetrics } : {}),
        ...(customMetrics ? { custom_metrics: customMetrics } : {}),
      }
      return pricingApi.simulatePricing(payload)
    },
    onSuccess: ({ data }) => {
      setResult(data)
      setError(null)
    },
    onError: (err) => {
      setResult(null)
      setError(describeError(err).message)
    },
  })

  return {
    currencies,
    registry,
    models,
    orgs,
    channels,
    effectiveModel,
    setModelPublicId,
    operation,
    setOperation,
    modality,
    currency,
    setCurrency: setCurrencyOverride,
    executionMode,
    setExecutionMode,
    ratedAtLocal,
    setRatedAtLocal,
    timePreset,
    setTimePreset,
    orgId,
    setOrgId,
    channelId,
    setChannelId,
    usageFields,
    updateUsageField: <K extends keyof SimulatorUsageFieldsState>(
      field: K,
      value: SimulatorUsageFieldsState[K]
    ) => setUsageFields((prev) => ({ ...prev, [field]: value })),
    formulaExtrasOpen,
    setFormulaExtrasOpen,
    result,
    error,
    isPending: mutation.isPending,
    handleSubmit: (event: React.FormEvent<HTMLFormElement>) => {
      event.preventDefault()
      setError(null)
      mutation.mutate()
    },
  }
}
