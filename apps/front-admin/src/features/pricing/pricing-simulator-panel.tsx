import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { catalogApi, channelsApi, opsApi, pricingApi } from '@/api'
import { type AttrValue, type Operation, type Usage } from '@gateway/ai/values'
import { type ExecutionMode } from '@gateway/kernel'
import { ChevronDown, Clock, Play } from 'lucide-react'
import {
  type SimulatePricingInput,
  type SimulatePricingResponse,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { formatCurrencyOptionLabel } from '@/lib/money'
import {
  buildBeijingPresetIso,
  operationModality,
  SIMULATOR_OPERATIONS,
} from '@/lib/pricing'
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
import { SectionCard } from '@/components/page/section-card'
import { PricingSimulatorResultCard } from './pricing-simulator-result-card'

const NONE_VALUE = '__none__'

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
  const [ratedAt, setRatedAt] = useState(() => new Date().toISOString())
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
      const payload: SimulatePricingInput = {
        model: effectiveModel,
        operation,
        currency,
        execution_mode: executionMode,
        ...(ratedAt.trim() ? { rated_at: ratedAt.trim() } : {}),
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
    <SectionCard
      title='定价实时试算器（Pricing Simulator）'
      description='选择模型、计费时间点（可一键切换高峰/闲时）与模拟用量，实时验证客户应收、上游成本、毛利与命中调价规则。'
    >
      <form
        onSubmit={(event) => {
          event.preventDefault()
          setError(null)
          mutation.mutate()
        }}
        className='space-y-4'
      >
        <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-model'>试算模型</Label>
            <Select value={effectiveModel} onValueChange={setModelPublicId}>
              <SelectTrigger id='sim-model'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-op'>操作类型</Label>
            <Select
              value={operation}
              onValueChange={(v) => setOperation(v as Operation)}
            >
              <SelectTrigger id='sim-op'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-currency'>客户结算币种</Label>
            <Select value={currency} onValueChange={setCurrency}>
              <SelectTrigger id='sim-currency'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-exec'>执行模式</Label>
            <Select
              value={executionMode}
              onValueChange={(v) => setExecutionMode(v as ExecutionMode)}
            >
              <SelectTrigger id='sim-exec'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='SYNC'>实时同步 (SYNC)</SelectItem>
                <SelectItem value='BATCH'>批量异步 (BATCH)</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-3'>
          <div className='grid gap-1.5 lg:col-span-1'>
            <Label htmlFor='sim-rated-at' className='flex items-center gap-1'>
              <Clock className='size-3.5' /> 模拟计费时间（ISO-8601）
            </Label>
            <Input
              id='sim-rated-at'
              value={ratedAt}
              onChange={(e) => setRatedAt(e.target.value)}
              className='font-mono text-xs'
            />
            <div className='flex flex-wrap gap-1.5 pt-0.5'>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2 text-xs'
                onClick={() => setRatedAt(new Date().toISOString())}
              >
                当前时间
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2 text-xs'
                onClick={() => setRatedAt(buildBeijingPresetIso(14, 0))}
              >
                DeepSeek 高峰 14:00
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                className='h-7 px-2 text-xs'
                onClick={() => setRatedAt(buildBeijingPresetIso(2, 0))}
              >
                DeepSeek 闲时 02:00
              </Button>
            </div>
          </div>
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-org'>模拟组织（可选，测试客户覆盖）</Label>
            <Select value={orgId} onValueChange={setOrgId}>
              <SelectTrigger id='sim-org'>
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
          <div className='grid gap-1.5'>
            <Label htmlFor='sim-ch'>模拟渠道（可选，测试渠道成本倍率）</Label>
            <Select value={channelId} onValueChange={setChannelId}>
              <SelectTrigger id='sim-ch'>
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

        <div className='rounded-md border p-3'>
          <p className='mb-2 text-xs font-semibold'>模拟用量与属性</p>
          {modality === 'text' && (
            <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
              <div className='grid gap-1'>
                <Label htmlFor='sim-in-tok' className='text-xs'>
                  输入 Token (input_tokens)
                </Label>
                <Input
                  id='sim-in-tok'
                  value={inputTokens}
                  onChange={(e) => setInputTokens(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-out-tok' className='text-xs'>
                  输出 Token (output_tokens)
                </Label>
                <Input
                  id='sim-out-tok'
                  value={outputTokens}
                  onChange={(e) => setOutputTokens(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-cache-tok' className='text-xs'>
                  缓存命中 Token（可选）
                </Label>
                <Input
                  id='sim-cache-tok'
                  value={cachedTokens}
                  onChange={(e) => setCachedTokens(e.target.value)}
                  placeholder='0'
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-reason-tok' className='text-xs'>
                  思考 Token（可选）
                </Label>
                <Input
                  id='sim-reason-tok'
                  value={reasoningTokens}
                  onChange={(e) => setReasoningTokens(e.target.value)}
                  placeholder='0'
                />
              </div>
            </div>
          )}

          {modality === 'image' && (
            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='grid gap-1'>
                <Label htmlFor='sim-imgs' className='text-xs'>
                  图片张数 (images)
                </Label>
                <Input
                  id='sim-imgs'
                  value={imagesCount}
                  onChange={(e) => setImagesCount(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-img-size' className='text-xs'>
                  尺寸 (attrs.size)
                </Label>
                <Input
                  id='sim-img-size'
                  value={attrSize}
                  onChange={(e) => setAttrSize(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-img-qual' className='text-xs'>
                  画质 (attrs.quality)
                </Label>
                <Input
                  id='sim-img-qual'
                  value={attrQuality}
                  onChange={(e) => setAttrQuality(e.target.value)}
                />
              </div>
            </div>
          )}

          {modality === 'video' && (
            <div className='grid gap-3 sm:grid-cols-3'>
              <div className='grid gap-1'>
                <Label htmlFor='sim-vid-sec' className='text-xs'>
                  视频秒数 (video_seconds)
                </Label>
                <Input
                  id='sim-vid-sec'
                  value={videoSeconds}
                  onChange={(e) => setVideoSeconds(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-vid-res' className='text-xs'>
                  分辨率 (attrs.resolution)
                </Label>
                <Input
                  id='sim-vid-res'
                  value={attrResolution}
                  onChange={(e) => setAttrResolution(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-vid-audio' className='text-xs'>
                  是否带音频 (attrs.has_audio)
                </Label>
                <Select
                  value={attrHasAudio}
                  onValueChange={(v) =>
                    setAttrHasAudio(v as 'any' | 'true' | 'false')
                  }
                >
                  <SelectTrigger id='sim-vid-audio'>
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
            <div className='grid gap-3 sm:grid-cols-2'>
              <div className='grid gap-1'>
                <Label htmlFor='sim-aud-sec' className='text-xs'>
                  音频秒数 (audio_seconds)
                </Label>
                <Input
                  id='sim-aud-sec'
                  value={audioSeconds}
                  onChange={(e) => setAudioSeconds(e.target.value)}
                />
              </div>
              <div className='grid gap-1'>
                <Label htmlFor='sim-chars' className='text-xs'>
                  输入字符数 (characters)
                </Label>
                <Input
                  id='sim-chars'
                  value={characters}
                  onChange={(e) => setCharacters(e.target.value)}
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
            <Button
              type='button'
              size='sm'
              variant='ghost'
              className='h-7 px-2 text-xs text-muted-foreground'
            >
              <span>
                公式扩展参数（可选：request_metrics 如
                megapixels/steps、custom.*）
              </span>
              <ChevronDown
                className={`ml-1 size-3.5 transition-transform ${formulaExtrasOpen ? 'rotate-180' : ''}`}
              />
            </Button>
          </CollapsibleTrigger>
          <CollapsibleContent className='mt-2 grid gap-3 rounded-md border bg-muted/20 p-3 sm:grid-cols-2'>
            <div className='grid gap-1'>
              <Label htmlFor='sim-req-metrics' className='text-xs'>
                请求指标（key=value 逗号分隔）
              </Label>
              <Input
                id='sim-req-metrics'
                className='font-mono text-xs'
                value={reqMetricsText}
                onChange={(e) => setReqMetricsText(e.target.value)}
                placeholder='例如 megapixels=2, steps=25'
              />
            </div>
            <div className='grid gap-1'>
              <Label htmlFor='sim-custom-metrics' className='text-xs'>
                自定义提取指标（custom.*，key=value 逗号分隔）
              </Label>
              <Input
                id='sim-custom-metrics'
                className='font-mono text-xs'
                value={customMetricsText}
                onChange={(e) => setCustomMetricsText(e.target.value)}
                placeholder='例如 compute_seconds=4, priority_weight=2'
              />
            </div>
          </CollapsibleContent>
        </Collapsible>

        <div className='flex justify-end'>
          <Button type='submit' disabled={mutation.isPending}>
            <Play className='size-4' />
            {mutation.isPending ? '试算中…' : '开始试算'}
          </Button>
        </div>
      </form>

      {error && (
        <Alert variant='destructive'>
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {result && (
        <PricingSimulatorResultCard result={result} registry={registry} />
      )}
    </SectionCard>
  )
}
