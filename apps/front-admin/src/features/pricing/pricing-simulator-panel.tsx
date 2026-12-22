import { useMemo, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { type AttrValue, type Operation, type Usage } from '@gateway/ai/values'
import { type ExecutionMode } from '@gateway/kernel'
import { catalogApi, channelsApi, opsApi, pricingApi } from '@/api'
import { AlertTriangle, Calculator, Clock, Play } from 'lucide-react'
import {
  type SimulatePricingInput,
  type SimulatePricingResponse,
} from '@/api/pricing'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import {
  formatCurrencyAtoms,
  formatCurrencyOptionLabel,
} from '@/lib/money'
import {
  buildBeijingPresetIso,
  dimensionLabel,
  formatRationalDisplay,
  operationModality,
  SIMULATOR_OPERATIONS,
} from '@/lib/pricing'
import { useCurrencies } from '@/hooks/use-currencies'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StatCard } from '@/components/display/stat-card'
import { StatusBadge } from '@/components/display/status-badge'
import { SectionCard } from '@/components/page/section-card'

const NONE_VALUE = '__none__'

function ceilAtomsFromRational(numStr: string, denStr: string): string {
  const num = BigInt(numStr)
  const den = BigInt(denStr)
  if (num <= 0n || den <= 0n) return '0'
  return ((num + den - 1n) / den).toString()
}

export function PricingSimulatorPanel() {
  const { currencies, registry } = useCurrencies()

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
  const [currency, setCurrency] = useState('CNY')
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
        | { audio_seconds?: string; video_seconds?: string }
        | undefined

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
            <Select
              value={effectiveModel}
              onValueChange={setModelPublicId}
            >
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
        <div className='space-y-4 border-t pt-4'>
          <div className='flex flex-wrap items-center justify-between gap-2'>
            <div className='flex items-center gap-2 text-sm font-semibold'>
              <Calculator className='size-4 text-primary' />
              <span>试算结果</span>
              <span className='font-mono text-xs font-normal text-muted-foreground'>
                计费时间：{formatDateTime(result.rated_at, true)}
              </span>
            </div>
            {result.margin?.is_negative_margin && (
              <Badge variant='destructive' className='gap-1'>
                <AlertTriangle className='size-3.5' /> 负毛利警告
              </Badge>
            )}
          </div>

          <div className='grid gap-3 sm:grid-cols-2 lg:grid-cols-4'>
            <StatCard
              label={`客户应收（${result.customer.currency}）`}
              value={formatCurrencyAtoms(
                result.customer.total_atoms,
                result.customer.currency,
                { registry }
              )}
              hint={
                result.customer.reservation_atoms
                  ? `预扣估算：${formatCurrencyAtoms(result.customer.reservation_atoms, result.customer.currency, { registry })}`
                  : `基础价卡币种：${result.customer.base_currency}`
              }
            />
            <StatCard
              label={`上游成本（${result.supplier?.currency ?? '未配置'}）`}
              value={
                result.supplier
                  ? formatCurrencyAtoms(
                      result.supplier.total_atoms,
                      result.supplier.currency,
                      { registry }
                    )
                  : '未匹配上游价卡'
              }
              hint={
                result.margin?.supplier_usd_atoms &&
                result.supplier?.currency !== 'USD'
                  ? `折合 USD：${formatCurrencyAtoms(result.margin.supplier_usd_atoms, 'USD', { registry })}`
                  : result.supplier
                    ? `基础价卡币种：${result.supplier.base_currency}`
                    : undefined
              }
            />
            <StatCard
              label='预计毛利 / 毛利率'
              value={
                result.margin?.gross_margin_atoms ? (
                  <span
                    className={
                      result.margin.is_negative_margin
                        ? 'text-destructive'
                        : undefined
                    }
                  >
                    {formatCurrencyAtoms(
                      result.margin.gross_margin_atoms,
                      result.margin.customer_currency,
                      { showSign: true, registry }
                    )}
                  </span>
                ) : (
                  '不可比较'
                )
              }
              hint={
                result.margin?.margin_bps
                  ? `毛利率 ${(Number(result.margin.margin_bps) / 100).toFixed(2)}%`
                  : (result.margin?.reason ?? '缺少可比汇率或上游价卡')
              }
            />
            <StatCard
              label='综合调价倍率'
              value={(() => {
                const m = formatRationalDisplay(
                  result.customer.combined_multiplier.numerator,
                  result.customer.combined_multiplier.denominator
                )
                return `${m.decimal}x`
              })()}
              hint={
                result.customer.fx_rate
                  ? `FX 汇率：${formatRationalDisplay(result.customer.fx_rate.numerator, result.customer.fx_rate.denominator).decimal}`
                  : '同币种直算（无 FX 折算）'
              }
            />
          </div>

          {result.margin?.is_negative_margin && (
            <Alert variant='destructive'>
              <AlertTriangle className='size-4' />
              <AlertTitle>负毛利告警</AlertTitle>
              <AlertDescription className='text-xs'>
                当前条件下客户应收低于上游成本，每笔调用将产生亏损；请检查峰谷折扣、客户覆盖或基础价卡。
              </AlertDescription>
            </Alert>
          )}

          <div className='space-y-2'>
            <p className='text-xs font-semibold'>
              命中调价规则（Applied Modifiers）
            </p>
            {result.customer.applied_modifiers.length === 0 ? (
              <p className='text-xs text-muted-foreground'>
                客户侧未命中峰谷或定向调价规则，按标准价卡 1.0x 计费。
              </p>
            ) : (
              <div className='flex flex-wrap gap-2'>
                {result.customer.applied_modifiers.map((mod) => (
                  <div
                    key={mod.id}
                    className='flex items-center gap-1.5 rounded-md border bg-muted/30 px-2.5 py-1.5 text-xs'
                  >
                    <StatusBadge domain='modifierLayer' value={mod.layer} />
                    <span className='font-medium'>{mod.name ?? mod.id}</span>
                    {mod.multiplier && (
                      <Badge variant='secondary' className='font-mono text-[11px]'>
                        {
                          formatRationalDisplay(
                            mod.multiplier.numerator,
                            mod.multiplier.denominator
                          ).decimal
                        }
                        x
                      </Badge>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div className='space-y-2'>
            <p className='text-xs font-semibold'>
              逐维度费用明细（客户侧 · {result.customer.currency}）
            </p>
            {result.customer.components.length === 0 ? (
              <p className='text-xs text-muted-foreground'>无计费明细项。</p>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>计费维度</TableHead>
                      <TableHead>计价曲线</TableHead>
                      <TableHead>原始用量</TableHead>
                      <TableHead>量化后用量</TableHead>
                      <TableHead className='text-right'>费用贡献</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {result.customer.components.map((comp, idx) => (
                      <TableRow key={`${comp.dimension}-${idx}`}>
                        <TableCell className='text-xs font-medium'>
                          {dimensionLabel(comp.dimension)}
                          <span className='ml-1.5 font-mono text-[11px] text-muted-foreground'>
                            ({comp.dimension})
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge variant='outline' className='font-mono text-[10px]'>
                            {comp.curve}
                          </Badge>
                        </TableCell>
                        <TableCell className='font-mono text-xs tabular-nums'>
                          {comp.raw_quantity}
                        </TableCell>
                        <TableCell className='font-mono text-xs tabular-nums'>
                          {comp.quantized_quantity}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs tabular-nums'>
                          {formatCurrencyAtoms(
                            ceilAtomsFromRational(
                              comp.numerator,
                              comp.denominator
                            ),
                            result.customer.currency,
                            { registry }
                          )}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )}
          </div>
        </div>
      )}
    </SectionCard>
  )
}
