import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { catalogApi, channelsApi, opsApi, pricingApi } from '@/api'
import { type AttrValue, type Operation, type Usage } from '@gateway/ai/values'
import { type ExecutionMode } from '@gateway/kernel'
import { Calculator, ChevronDown, Clock, Play } from 'lucide-react'
import {
  type SimulatePricingInput,
  type SimulatePricingResponse,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { localInputToIso, nowLocalInput } from '@/lib/datetime'
import { formatCurrencyOptionLabel } from '@/lib/money'
import { operationModality, SIMULATOR_OPERATIONS } from '@/lib/pricing'
import { cn } from '@/lib/utils'
import {
  useCurrencies,
  usePlatformDefaultCurrency,
} from '@/hooks/use-currencies'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { EmptyState } from '@/components/page/empty-state'
import { PricingSimulatorResultCard } from './pricing-simulator-result-card'

const NONE_VALUE = '__none__'

function buildLocalPresetDateTime(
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

export function PricingSimulatorPanel() {
  const { currencies, registry } = useCurrencies()
  const platformDefaultCurrency = usePlatformDefaultCurrency('CNY')

  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const orgsQuery = useQuery({
    queryKey: ['admin-orgs'],
    queryFn: () => opsApi.listOrgs({ limit: 100 }),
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
  const setCurrency = setCurrencyOverride
  const [executionMode, setExecutionMode] = useState<ExecutionMode>('SYNC')
  const [ratedAtLocal, setRatedAtLocal] = useState(() => nowLocalInput())
  const [timePreset, setTimePreset] = useState<
    'now' | 'peak' | 'offpeak' | 'custom'
  >('now')
  const [orgId, setOrgId] = useState(NONE_VALUE)
  const [channelId, setChannelId] = useState(NONE_VALUE)

  const [inputTokens, setInputTokens] = useState('100000')
  const [outputTokens, setOutputTokens] = useState('25000')
  const [cachedTokens, setCachedTokens] = useState('')
  const [reasoningTokens, setReasoningTokens] = useState('')
  const [imagesCount, setImagesCount] = useState('1')
  const [videoSeconds, setVideoSeconds] = useState('5')
  const [audioSeconds, setAudioSeconds] = useState('60')
  const [characters, setCharacters] = useState('10000')

  const [attrSize, setAttrSize] = useState('1024x1024')
  const [attrQuality, setAttrQuality] = useState('high')
  const [attrResolution, setAttrResolution] = useState('1080p')
  const [attrHasAudio, setAttrHasAudio] = useState<'any' | 'true' | 'false'>(
    'true'
  )
  const [formulaExtrasOpen, setFormulaExtrasOpen] = useState(false)
  const [reqMetricsText, setReqMetricsText] = useState('')
  const [customMetricsText, setCustomMetricsText] = useState('')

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

      if (modality === 'text') {
        if (inputTokens.trim()) usage.input_tokens = inputTokens.trim()
        if (outputTokens.trim()) usage.output_tokens = outputTokens.trim()
        if (cachedTokens.trim()) usage.cached_input_tokens = cachedTokens.trim()
        if (reasoningTokens.trim()) {
          usage.reasoning_tokens = reasoningTokens.trim()
        }
      } else if (modality === 'image') {
        if (imagesCount.trim()) usage.images = imagesCount.trim()
        if (attrSize.trim()) attrs.size = attrSize.trim()
        if (attrQuality.trim()) attrs.quality = attrQuality.trim()
      } else if (modality === 'video') {
        if (videoSeconds.trim()) {
          usage.video_seconds = videoSeconds.trim()
          durationSeconds = { video_seconds: videoSeconds.trim() }
        }
        if (attrResolution.trim()) attrs.resolution = attrResolution.trim()
        if (attrHasAudio === 'true') attrs.has_audio = true
        if (attrHasAudio === 'false') attrs.has_audio = false
      } else {
        if (operation === 'speech' && characters.trim()) {
          usage.characters = characters.trim()
        }
        if (audioSeconds.trim()) {
          usage.audio_seconds = audioSeconds.trim()
          durationSeconds = { audio_seconds: audioSeconds.trim() }
        }
      }

      const requestMetrics = parseKeyValueMetrics(reqMetricsText)
      const customMetrics = parseKeyValueMetrics(customMetricsText)
      const ratedAtIso = localInputToIso(ratedAtLocal)
      const payload: SimulatePricingInput = {
        model: effectiveModel,
        operation,
        currency,
        execution_mode: executionMode,
        ...(ratedAtIso ? { rated_at: ratedAtIso } : {}),
        ...(orgId !== NONE_VALUE ? { organization_id: orgId } : {}),
        ...(channelId !== NONE_VALUE ? { channel_id: channelId } : {}),
        ...(Object.keys(attrs).length > 0 ? { attrs } : {}),
        usage,
        ...(operation === 'speech' && characters.trim()
          ? { input_characters: characters.trim() }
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

  return (
    <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-12'>
      <section className='token-card space-y-4 p-5 lg:col-span-5'>
        <div className='flex items-center justify-between gap-2'>
          <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
            试算条件配置
          </h2>
          <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
            V11 精确引擎
          </span>
        </div>

        <form
          onSubmit={(event) => {
            event.preventDefault()
            setError(null)
            mutation.mutate()
          }}
          className='space-y-4'
        >
          <div className='grid grid-cols-2 gap-3'>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-model'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                试算模型
              </Label>
              <Select value={effectiveModel} onValueChange={setModelPublicId}>
                <SelectTrigger
                  id='sim-model'
                  className='font-mono-tabular w-full min-w-0'
                >
                  <SelectValue placeholder='选择模型' />
                </SelectTrigger>
                <SelectContent>
                  {models.map((item) => (
                    <SelectItem key={item.id} value={item.public_id}>
                      {item.public_id}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-op'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                操作类型
              </Label>
              <Select
                value={operation}
                onValueChange={(v) => setOperation(v as Operation)}
              >
                <SelectTrigger id='sim-op' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {SIMULATOR_OPERATIONS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-currency'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                客户结算币种
              </Label>
              <Select value={currency} onValueChange={setCurrency}>
                <SelectTrigger
                  id='sim-currency'
                  className='font-mono-tabular w-full min-w-0'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {currencies.map((item) => (
                    <SelectItem key={item.code} value={item.code}>
                      {formatCurrencyOptionLabel(item)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-exec'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                执行模式
              </Label>
              <Select
                value={executionMode}
                onValueChange={(v) => setExecutionMode(v as ExecutionMode)}
              >
                <SelectTrigger id='sim-exec' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='SYNC'>实时同步 (SYNC)</SelectItem>
                  <SelectItem value='BATCH'>批量异步 (BATCH)</SelectItem>
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className='space-y-2'>
            <Label
              htmlFor='sim-rated-at'
              className='flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]'
            >
              <Clock className='size-3.5 text-[var(--brand-primary)]' />{' '}
              模拟计费时间
            </Label>
            <Input
              id='sim-rated-at'
              type='datetime-local'
              step={1}
              value={ratedAtLocal}
              onChange={(e) => {
                setTimePreset('custom')
                setRatedAtLocal(e.target.value)
              }}
              className='font-mono-tabular text-[12px]'
            />
            <div className='flex flex-wrap items-center gap-1.5'>
              <button
                type='button'
                onClick={() => {
                  setTimePreset('now')
                  setRatedAtLocal(nowLocalInput())
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  timePreset === 'now'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                当前时间
              </button>
              <button
                type='button'
                onClick={() => {
                  setTimePreset('peak')
                  setRatedAtLocal(buildLocalPresetDateTime(14, 0))
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  timePreset === 'peak'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                白天高峰 14:00
              </button>
              <button
                type='button'
                onClick={() => {
                  setTimePreset('offpeak')
                  setRatedAtLocal(buildLocalPresetDateTime(2, 0))
                }}
                className={cn(
                  'rounded-lg border px-2.5 py-1 text-[11.5px] whitespace-nowrap transition-colors',
                  timePreset === 'offpeak'
                    ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                    : 'border-[var(--border-subtle)] bg-[var(--bg-surface)] font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface-subtle)]'
                )}
              >
                夜间闲时 02:00
              </button>
            </div>
          </div>

          <div className='grid grid-cols-2 gap-3'>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-org'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                模拟组织（可选）
              </Label>
              <Select value={orgId} onValueChange={setOrgId}>
                <SelectTrigger id='sim-org' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>不指定组织</SelectItem>
                  {orgs.map((org) => (
                    <SelectItem key={org.id} value={org.id}>
                      {org.name} ({org.settlement_currency})
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid min-w-0 gap-1'>
              <Label
                htmlFor='sim-ch'
                className='text-[11.5px] font-semibold text-[var(--text-secondary)]'
              >
                模拟渠道（可选）
              </Label>
              <Select value={channelId} onValueChange={setChannelId}>
                <SelectTrigger id='sim-ch' className='w-full min-w-0'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={NONE_VALUE}>不指定渠道</SelectItem>
                  {channels.map((ch) => (
                    <SelectItem key={ch.id} value={ch.id}>
                      {ch.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          </div>

          <div className='space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5'>
            <p className='text-[12px] font-semibold text-[var(--text-primary)]'>
              模拟用量与属性
            </p>
            {modality === 'text' && (
              <div className='grid grid-cols-2 gap-3'>
                <div className='grid gap-1'>
                  <Label
                    htmlFor='sim-in-tok'
                    className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
                  >
                    <span>输入 Token</span>
                    <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                      input_tokens
                    </span>
                  </Label>
                  <Input
                    id='sim-in-tok'
                    value={inputTokens}
                    onChange={(e) => setInputTokens(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label
                    htmlFor='sim-out-tok'
                    className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
                  >
                    <span>输出 Token</span>
                    <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                      output_tokens
                    </span>
                  </Label>
                  <Input
                    id='sim-out-tok'
                    value={outputTokens}
                    onChange={(e) => setOutputTokens(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label
                    htmlFor='sim-cache-tok'
                    className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
                  >
                    <span>缓存命中 Token</span>
                    <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                      cached_input_tokens
                    </span>
                  </Label>
                  <Input
                    id='sim-cache-tok'
                    value={cachedTokens}
                    onChange={(e) => setCachedTokens(e.target.value)}
                    placeholder='0'
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label
                    htmlFor='sim-reason-tok'
                    className='flex items-baseline justify-between gap-1 text-[11.5px] font-medium text-[var(--text-secondary)]'
                  >
                    <span>推理思考 Token</span>
                    <span className='font-mono-tabular text-[10.5px] font-normal text-[var(--text-muted)]'>
                      reasoning_tokens
                    </span>
                  </Label>
                  <Input
                    id='sim-reason-tok'
                    value={reasoningTokens}
                    onChange={(e) => setReasoningTokens(e.target.value)}
                    placeholder='0'
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
              </div>
            )}

            {modality === 'image' && (
              <div className='grid grid-cols-2 gap-3'>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-imgs' className='text-[11.5px]'>
                    图片张数 (images)
                  </Label>
                  <Input
                    id='sim-imgs'
                    value={imagesCount}
                    onChange={(e) => setImagesCount(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-img-size' className='text-[11.5px]'>
                    尺寸 (attrs.size)
                  </Label>
                  <Input
                    id='sim-img-size'
                    value={attrSize}
                    onChange={(e) => setAttrSize(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)]'
                  />
                </div>
                <div className='col-span-2 grid gap-1'>
                  <Label htmlFor='sim-img-qual' className='text-[11.5px]'>
                    画质 (attrs.quality)
                  </Label>
                  <Input
                    id='sim-img-qual'
                    value={attrQuality}
                    onChange={(e) => setAttrQuality(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)]'
                  />
                </div>
              </div>
            )}

            {modality === 'video' && (
              <div className='grid grid-cols-2 gap-3'>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-vid-sec' className='text-[11.5px]'>
                    视频秒数 (video_seconds)
                  </Label>
                  <Input
                    id='sim-vid-sec'
                    value={videoSeconds}
                    onChange={(e) => setVideoSeconds(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-vid-res' className='text-[11.5px]'>
                    分辨率 (attrs.resolution)
                  </Label>
                  <Input
                    id='sim-vid-res'
                    value={attrResolution}
                    onChange={(e) => setAttrResolution(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)]'
                  />
                </div>
                <div className='col-span-2 grid gap-1'>
                  <Label htmlFor='sim-vid-audio' className='text-[11.5px]'>
                    是否带音频 (attrs.has_audio)
                  </Label>
                  <Select
                    value={attrHasAudio}
                    onValueChange={(v) =>
                      setAttrHasAudio(v as 'any' | 'true' | 'false')
                    }
                  >
                    <SelectTrigger
                      id='sim-vid-audio'
                      className='w-full min-w-0 bg-[var(--bg-surface)]'
                    >
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='any'>不指定</SelectItem>
                      <SelectItem value='true'>带音频 (true)</SelectItem>
                      <SelectItem value='false'>无音频 (false)</SelectItem>
                    </SelectContent>
                  </Select>
                </div>
              </div>
            )}

            {modality === 'audio' && (
              <div className='grid grid-cols-2 gap-3'>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-aud-sec' className='text-[11.5px]'>
                    音频秒数 (audio_seconds)
                  </Label>
                  <Input
                    id='sim-aud-sec'
                    value={audioSeconds}
                    onChange={(e) => setAudioSeconds(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
                <div className='grid gap-1'>
                  <Label htmlFor='sim-chars' className='text-[11.5px]'>
                    输入字符数 (characters)
                  </Label>
                  <Input
                    id='sim-chars'
                    value={characters}
                    onChange={(e) => setCharacters(e.target.value)}
                    className='font-mono-tabular bg-[var(--bg-surface)] text-right'
                  />
                </div>
              </div>
            )}
          </div>

          <Collapsible
            open={formulaExtrasOpen}
            onOpenChange={setFormulaExtrasOpen}
          >
            <CollapsibleTrigger asChild>
              <button
                type='button'
                className='flex w-full items-center justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2 text-[12px] font-medium text-[var(--text-secondary)] transition-colors hover:text-[var(--text-primary)]'
              >
                <span>公式扩展参数 (req.* / custom.*)</span>
                <ChevronDown
                  className={cn(
                    'size-3.5 transition-transform',
                    formulaExtrasOpen && 'rotate-180'
                  )}
                />
              </button>
            </CollapsibleTrigger>
            <CollapsibleContent className='mt-2 space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3'>
              <div className='grid gap-1'>
                <Label htmlFor='sim-req-metrics' className='text-[11.5px]'>
                  请求指标（key=value 逗号分隔）
                </Label>
                <Input
                  id='sim-req-metrics'
                  className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
                  value={reqMetricsText}
                  onChange={(e) => setReqMetricsText(e.target.value)}
                  placeholder='例如 megapixels=2, steps=25'
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-custom-metrics' className='text-[11.5px]'>
                  自定义提取指标（custom.*，key=value 逗号分隔）
                </Label>
                <Input
                  id='sim-custom-metrics'
                  className='font-mono-tabular bg-[var(--bg-surface)] text-[12px]'
                  value={customMetricsText}
                  onChange={(e) => setCustomMetricsText(e.target.value)}
                  placeholder='例如 compute_seconds=4, priority_weight=2'
                />
              </div>
            </CollapsibleContent>
          </Collapsible>

          <Button
            type='submit'
            size='lg'
            className='w-full'
            disabled={mutation.isPending}
          >
            <Play className='size-4' />
            {mutation.isPending ? '试算中…' : '开始试算'}
          </Button>
        </form>
      </section>

      <section className='token-card p-5 lg:col-span-7'>
        {error && (
          <Alert variant='destructive' className='mb-4'>
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}

        {result ? (
          <PricingSimulatorResultCard result={result} registry={registry} />
        ) : (
          <EmptyState
            icon={<Calculator className='size-5' />}
            title='试算结果与毛利拆解'
            description='在左侧配置模型、模拟计费时间（支持高峰/闲时一键切换）与模拟用量，点击「开始试算」实时核算客户应收、上游成本、预计毛利与生效调价链路。'
            className='min-h-[540px]'
          />
        )}
      </section>
    </div>
  )
}
