import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { catalogApi, opsApi } from '@/api'
import {
  buildPlaygroundCurl,
  playgroundLabels,
  runPlayground,
} from '@gateway/ai/playground'
import {
  isConversationalOperation,
  playgroundOperations,
  type PlaygroundOperation,
} from '@gateway/ai/values'
import {
  publicApiKeyHeaders,
  publicInferenceDisplayPath,
  publicInferencePath,
} from '@gateway/contracts/public-inference'
import {
  ArrowUpRight,
  ChevronDown,
  ChevronUp,
  Copy,
  Eye,
  EyeOff,
  Play,
  Sparkles,
  Square,
} from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { resolveGatewayCurlOrigin } from '@/lib/quickstart'
import { cn } from '@/lib/utils'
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
import { Switch } from '@/components/ui/switch'
import { Textarea } from '@/components/ui/textarea'
import { CopyableText } from '@/components/display/copyable-text'
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'

const ROUTING_SUFFIXES = [':floor', ':nitro', ':thinking'] as const
type RoutingSuffix = (typeof ROUTING_SUFFIXES)[number]

function splitModelSuffix(raw: string): {
  base: string
  suffix: RoutingSuffix | ''
} {
  const trimmed = raw.trim()
  for (const suffix of ROUTING_SUFFIXES) {
    if (trimmed.endsWith(suffix)) {
      return { base: trimmed.slice(0, -suffix.length), suffix }
    }
  }
  return { base: trimmed, suffix: '' }
}

export function AdminPlaygroundPage() {
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const modelOptions = modelsQuery.data?.items ?? []

  const [protocol, setProtocol] = useState<PlaygroundOperation>('chat')
  const [selectedCatalogModel, setSelectedCatalogModel] = useState('')
  const [routingSuffix, setRoutingSuffix] = useState<RoutingSuffix | ''>('')
  const [customModelMode, setCustomModelMode] = useState(false)
  const [customModelInput, setCustomModelInput] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [showKey, setShowKey] = useState(false)
  const [systemPrompt, setSystemPrompt] = useState(
    'You are a helpful AI assistant.'
  )
  const [userPrompt, setUserPrompt] = useState(
    '请用一句话介绍 Super Token Gateway 的多协议网关能力。'
  )
  const [maxTokens, setMaxTokens] = useState('512')
  const [temperature, setTemperature] = useState('0.7')
  const [stream, setStream] = useState(true)
  const [running, setRunning] = useState(false)
  const [output, setOutput] = useState('')
  const [reasoning, setReasoning] = useState('')
  const [imageUrls, setImageUrls] = useState<string[]>([])
  const [audioUrl, setAudioUrl] = useState<string | null>(null)
  const [rawResponse, setRawResponse] = useState<unknown>(null)
  const [rawExpanded, setRawExpanded] = useState(true)
  const [meta, setMeta] = useState<{
    status?: number
    latencyMs?: string
    requestId?: string
    routedModel?: string
    cost?: string
  }>({})
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])
  useEffect(() => {
    if (audioUrl) return () => URL.revokeObjectURL(audioUrl)
  }, [audioUrl])

  const hasCatalogModels = modelOptions.length > 0
  const useCustomInput = customModelMode || !hasCatalogModels
  const resolvedCatalogBase =
    selectedCatalogModel &&
    modelOptions.some((o) => o.public_id === selectedCatalogModel)
      ? selectedCatalogModel
      : (modelOptions[0]?.public_id ?? '')
  const effectiveModel = useCustomInput
    ? customModelInput.trim()
    : resolvedCatalogBase
      ? `${resolvedCatalogBase}${routingSuffix}`
      : ''

  const canStream = isConversationalOperation(protocol)

  function handleToggleCustomMode(checked: boolean) {
    if (checked) {
      setCustomModelInput(effectiveModel)
      setCustomModelMode(true)
      return
    }
    const { base, suffix } = splitModelSuffix(customModelInput)
    if (base && modelOptions.some((o) => o.public_id === base)) {
      setSelectedCatalogModel(base)
    }
    setRoutingSuffix(suffix)
    setCustomModelMode(false)
  }

  function handleSuffixClick(suffix: RoutingSuffix) {
    if (useCustomInput) {
      const { base, suffix: current } = splitModelSuffix(customModelInput)
      const targetBase = base || resolvedCatalogBase
      if (!targetBase) return
      setCustomModelInput(
        current === suffix ? targetBase : `${targetBase}${suffix}`
      )
      return
    }
    setRoutingSuffix((prev) => (prev === suffix ? '' : suffix))
  }

  function copyCurl() {
    const chosenModel = effectiveModel || 'your-model'
    const streaming = canStream && stream
    const parsedTemperature = Number(temperature)
    const curl = buildPlaygroundCurl({
      url: `${resolveGatewayCurlOrigin()}${publicInferencePath(protocol, chosenModel, streaming)}`,
      authHeaders: publicApiKeyHeaders(
        protocol,
        apiKey.trim() ? 'YOUR_API_KEY' : 'sk_...'
      ),
      operation: protocol,
      model: chosenModel,
      systemPrompt: systemPrompt.trim(),
      userPrompt,
      maxTokens: Math.max(1, Number(maxTokens) || 512),
      temperature: Number.isFinite(parsedTemperature) ? parsedTemperature : 0.7,
      stream: streaming,
      ...(protocol === 'speech' ? { outputFile: 'speech.mp3' } : {}),
    })
    void navigator.clipboard.writeText(curl)
    toast.success('cURL 命令已复制（已自动脱敏密钥）')
  }

  async function run() {
    if (abortRef.current) return
    const chosenModel = effectiveModel
    if (!chosenModel) {
      setError('请选择或填写模型名称')
      return
    }
    if (chosenModel.length > 150) {
      setError('模型名称不能超过 150 个字符')
      return
    }
    const trimmedKey = apiKey.trim()
    if (!trimmedKey) {
      setError('请填写用于测试的推理 API Key（如 sk_...）')
      return
    }
    if (trimmedKey.length > 256) {
      setError('推理 API Key 不能超过 256 个字符')
      return
    }
    setAudioUrl(null)
    setRunning(true)
    setError(null)
    setOutput('')
    setReasoning('')
    setImageUrls([])
    setRawResponse(null)
    setMeta({})

    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller
    try {
      const result = await runPlayground({
        operation: protocol,
        model: chosenModel,
        apiKey,
        systemPrompt,
        userPrompt,
        maxTokens,
        temperature,
        stream,
        signal,
        send: opsApi.runPlayground,
        captureFrames: true,
        onResponse: (received) =>
          setMeta({ ...received, latencyMs: `${received.latencyMs} ms` }),
        onProgress(progress) {
          setOutput(progress.text)
          setReasoning(progress.reasoning)
        },
      })
      signal.throwIfAborted()
      setOutput(result.text)
      setReasoning(result.reasoning)
      setImageUrls(result.imageUrls ?? [])
      if (result.audio) setAudioUrl(URL.createObjectURL(result.audio))
      setRawResponse(result.raw ?? null)
      setMeta({ ...result.meta, latencyMs: `${result.meta.latencyMs} ms` })
    } catch (err) {
      if (!signal.aborted) {
        setError(describeError(err).message)
      }
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }

  const activeSuffix = useCustomInput
    ? splitModelSuffix(customModelInput).suffix
    : routingSuffix

  return (
    <PageLayout
      title='多协议调试台'
      description='实时验证统一协议端点、路由后缀策略、SSE 流式首字延迟与单次计费明细。'
    >
      <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1.5'>
        <div
          role='group'
          aria-label='入口协议切换'
          className='no-scrollbar flex flex-1 items-center gap-1 overflow-x-auto'
        >
          {playgroundOperations.map((operation) => {
            const active = protocol === operation
            return (
              <button
                key={operation}
                type='button'
                aria-pressed={active}
                onClick={() => setProtocol(operation)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-[12.5px] whitespace-nowrap transition-colors',
                  active
                    ? 'bg-[var(--brand-primary)] font-semibold text-[var(--text-on-brand)] shadow-xs'
                    : 'font-medium text-[var(--text-secondary)] hover:bg-[var(--bg-surface)] hover:text-[var(--text-primary)]'
                )}
              >
                {playgroundLabels[operation]}
              </button>
            )
          })}
        </div>
        <div className='font-mono-tabular flex h-8 shrink-0 items-center gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] text-[var(--text-secondary)]'>
          <span className='size-2 rounded-full bg-[var(--status-success)]' />
          <span>POST {publicInferenceDisplayPath(protocol)}</span>
        </div>
      </div>

      <section className='grid grid-cols-12 items-stretch gap-5'>
        <div className='token-card col-span-12 flex flex-col justify-between gap-4 p-5 xl:col-span-5'>
          <div className='space-y-4'>
            <div className='space-y-2'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <Label
                  htmlFor='pg-model'
                  className='text-[12.5px] font-semibold'
                >
                  模型名称（支持 :floor / :nitro / :thinking）
                </Label>
                <div className='flex flex-wrap items-center gap-2'>
                  <div className='flex items-center gap-1'>
                    {ROUTING_SUFFIXES.map((suffix) => (
                      <button
                        key={suffix}
                        type='button'
                        aria-pressed={activeSuffix === suffix}
                        onClick={() => handleSuffixClick(suffix)}
                        className={cn(
                          'font-mono-tabular rounded-md border px-2 py-0.5 text-[11px] transition-colors',
                          activeSuffix === suffix
                            ? 'border-[var(--brand-border)] bg-[var(--brand-soft)] font-semibold text-[var(--brand-on-soft)]'
                            : 'border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                        )}
                      >
                        {suffix}
                      </button>
                    ))}
                  </div>
                  {hasCatalogModels && (
                    <label className='inline-flex cursor-pointer items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)] select-none'>
                      <Switch
                        id='pg-custom-model-toggle'
                        checked={customModelMode}
                        onCheckedChange={handleToggleCustomMode}
                        className='scale-75'
                      />
                      <span>自定义模型 ID</span>
                    </label>
                  )}
                </div>
              </div>
              {useCustomInput ? (
                <Input
                  id='pg-model'
                  value={customModelInput}
                  placeholder={
                    hasCatalogModels
                      ? '输入自定义模型 ID 或带路由后缀的模型名'
                      : '选择模型或填写模型 ID'
                  }
                  onChange={(event) => setCustomModelInput(event.target.value)}
                  className='font-mono-tabular'
                />
              ) : (
                <div className='space-y-1.5'>
                  <Select
                    value={resolvedCatalogBase}
                    onValueChange={(next) => {
                      if (next) setSelectedCatalogModel(next)
                    }}
                  >
                    <SelectTrigger
                      id='pg-model'
                      aria-label='模型名称'
                      className='font-mono-tabular w-full'
                    >
                      <SelectValue placeholder='从模型目录选择' />
                    </SelectTrigger>
                    <SelectContent>
                      {modelOptions.map((item) => (
                        <SelectItem key={item.id} value={item.public_id}>
                          {item.public_id}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  {routingSuffix && effectiveModel && (
                    <div className='font-mono-tabular text-[11.5px] text-[var(--brand-text)]'>
                      实际请求模型：{effectiveModel}
                    </div>
                  )}
                </div>
              )}
            </div>

            <div className='space-y-1.5'>
              <div className='flex flex-wrap items-center justify-between gap-2'>
                <Label
                  htmlFor='pg-apikey'
                  className='text-[12.5px] font-semibold'
                >
                  推理 API Key
                </Label>
                <div className='flex items-center gap-2.5 text-[11.5px]'>
                  <Link
                    to='/api-keys'
                    className='inline-flex items-center gap-0.5 font-medium text-[var(--brand-text)] hover:underline'
                  >
                    <span>前往全局 API Key</span>
                    <ArrowUpRight className='size-3' aria-hidden='true' />
                  </Link>
                  <Link
                    to='/quickstart'
                    className='inline-flex items-center gap-0.5 font-medium text-[var(--text-secondary)] hover:text-[var(--brand-text)] hover:underline'
                  >
                    <span>60秒快速向导</span>
                    <ArrowUpRight className='size-3' aria-hidden='true' />
                  </Link>
                </div>
              </div>
              <div className='flex gap-2'>
                <Input
                  id='pg-apikey'
                  type={showKey ? 'text' : 'password'}
                  autoComplete='new-password'
                  spellCheck={false}
                  value={apiKey}
                  placeholder='sk_live_...'
                  onChange={(event) => setApiKey(event.target.value)}
                  className='font-mono-tabular'
                />
                <Button
                  type='button'
                  variant='outline'
                  size='icon'
                  aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}
                  onClick={() => setShowKey((prev) => !prev)}
                >
                  {showKey ? (
                    <EyeOff className='size-4' />
                  ) : (
                    <Eye className='size-4' />
                  )}
                </Button>
              </div>
            </div>

            {canStream && (
              <div className='grid grid-cols-3 gap-2.5'>
                <div className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
                  <Label
                    htmlFor='pg-max-tokens'
                    className='text-[11px] font-medium text-[var(--text-muted)]'
                  >
                    Max Tokens
                  </Label>
                  <Input
                    id='pg-max-tokens'
                    type='number'
                    min={1}
                    value={maxTokens}
                    onChange={(event) => setMaxTokens(event.target.value)}
                    className='font-mono-tabular mt-1.5 h-8 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-[13px] font-semibold'
                  />
                </div>
                <div className='rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
                  <Label
                    htmlFor='pg-temp'
                    className='text-[11px] font-medium text-[var(--text-muted)]'
                  >
                    Temperature
                  </Label>
                  <Input
                    id='pg-temp'
                    type='number'
                    step='0.1'
                    min={0}
                    max={2}
                    value={temperature}
                    onChange={(event) => setTemperature(event.target.value)}
                    className='font-mono-tabular mt-1.5 h-8 border-[var(--border-strong)] bg-[var(--bg-surface)] px-2.5 text-[13px] font-semibold'
                  />
                </div>
                <div className='flex flex-col justify-between rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-2.5'>
                  <Label
                    htmlFor='pg-stream'
                    className='text-[11px] font-medium text-[var(--text-muted)]'
                  >
                    启用流式输出（SSE）
                  </Label>
                  <div className='mt-1.5 flex h-8 items-center justify-between'>
                    <span className='text-[12px] font-semibold text-[var(--brand-text)]'>
                      {stream ? '开启' : '关闭'}
                    </span>
                    <Switch
                      id='pg-stream'
                      checked={stream}
                      onCheckedChange={setStream}
                    />
                  </div>
                </div>
              </div>
            )}

            {(canStream || protocol === 'rerank') && (
              <div className='space-y-1.5'>
                <Label
                  htmlFor='pg-system'
                  className='text-[12.5px] font-semibold'
                >
                  {protocol === 'rerank'
                    ? '候选文档（每行一条）'
                    : 'System 提示词'}
                </Label>
                <Textarea
                  id='pg-system'
                  rows={2}
                  value={systemPrompt}
                  onChange={(event) => setSystemPrompt(event.target.value)}
                  className='bg-[var(--bg-surface-subtle)]'
                />
              </div>
            )}

            <div className='space-y-1.5'>
              <Label htmlFor='pg-user' className='text-[12.5px] font-semibold'>
                {canStream ? 'User 消息输入' : '提示词 / 输入内容'}
              </Label>
              <Textarea
                id='pg-user'
                rows={4}
                value={userPrompt}
                onChange={(event) => setUserPrompt(event.target.value)}
              />
            </div>
          </div>

          <div className='flex flex-wrap items-center justify-between gap-2.5 border-t border-[var(--border-subtle)] pt-3.5'>
            <div className='flex flex-wrap items-center gap-2'>
              <Button disabled={running} onClick={() => void run()}>
                <Play className='size-3.5' />
                {running ? '请求中…' : '发送请求'}
              </Button>
              <Button type='button' variant='outline' onClick={copyCurl}>
                <Copy className='size-3.5' />
                复制 cURL
              </Button>
            </div>
            <Button
              type='button'
              variant='outline'
              disabled={!running}
              onClick={() => abortRef.current?.abort()}
            >
              <Square className='size-3.5' />
              停止
            </Button>
          </div>
        </div>

        <div className='token-card col-span-12 flex flex-col gap-4 p-5 xl:col-span-7'>
          <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2'>
            <div className='flex flex-wrap items-center gap-1.5'>
              {meta.status !== undefined ? (
                <Badge
                  variant={meta.status < 400 ? 'success' : 'destructive'}
                  className='font-mono-tabular'
                >
                  HTTP {meta.status}
                </Badge>
              ) : (
                <Badge variant='outline'>待发送</Badge>
              )}
              {meta.latencyMs && (
                <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)]'>
                  耗时 {meta.latencyMs}
                </span>
              )}
              {meta.routedModel && (
                <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--status-info)]'>
                  路由模型 {meta.routedModel}
                </span>
              )}
              {meta.cost && (
                <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--brand-text)]'>
                  费用 {meta.cost}
                </span>
              )}
            </div>
            {meta.requestId && (
              <div className='flex shrink-0 items-center gap-1.5'>
                <CopyableText
                  value={meta.requestId}
                  className='max-w-none rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px]'
                />
                <Link
                  to='/request-logs'
                  className='btn-nowrap hover-brand-soft inline-flex items-center gap-0.5 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2 py-1 text-[11.5px] font-semibold text-[var(--brand-on-soft)] transition-colors'
                >
                  <span>计费轨迹</span>
                  <ArrowUpRight className='size-3' />
                </Link>
              </div>
            )}
          </div>

          {error && (
            <Alert variant='destructive'>
              <AlertTitle>请求失败</AlertTitle>
              <AlertDescription className='break-all'>{error}</AlertDescription>
            </Alert>
          )}

          {reasoning && (
            <details
              open
              className='rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)]/70 p-3.5'
            >
              <summary className='flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold text-[var(--brand-on-soft)]'>
                <Sparkles className='size-3.5 text-[var(--brand-text)]' />
                思考过程（Reasoning / Thinking）
              </summary>
              <pre className='mt-2 text-[12px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]'>
                {reasoning}
              </pre>
            </details>
          )}

          {imageUrls.length > 0 && (
            <div className='grid gap-3 sm:grid-cols-2'>
              {imageUrls.map((url, idx) => (
                <img
                  key={idx}
                  src={url}
                  alt={`生成图像 ${idx + 1}`}
                  className='w-full rounded-xl border border-[var(--border-subtle)] object-cover'
                />
              ))}
            </div>
          )}

          {audioUrl && (
            <audio controls src={audioUrl} className='w-full'>
              您的浏览器不支持音频播放。
            </audio>
          )}

          <div className='min-h-[220px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]/50 p-4 text-[13.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]'>
            {output || (
              <div className='flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center'>
                <span className='text-[13px] font-medium text-[var(--text-secondary)]'>
                  {running ? '正在等待上游流式响应…' : '等待调试请求输出'}
                </span>
                <span className='text-[12px] text-[var(--text-muted)]'>
                  点击左侧「发送请求」验证统一协议响应、思考过程与计费明细
                </span>
              </div>
            )}
          </div>

          <div className='mt-auto overflow-hidden rounded-xl border border-[#1f2937] bg-[var(--bg-code)]'>
            <div className='flex items-center justify-between border-b border-[#1f2937] px-4 py-2.5'>
              <div className='font-mono-tabular flex items-center gap-2 text-[12px] font-medium text-gray-300'>
                <span
                  className={cn(
                    'size-2 rounded-full',
                    rawResponse !== null ? 'bg-emerald-400' : 'bg-gray-500'
                  )}
                />
                <span>原始协议负载 (SSE / JSON)</span>
              </div>
              <button
                type='button'
                aria-expanded={rawExpanded}
                onClick={() => setRawExpanded((prev) => !prev)}
                className='inline-flex items-center gap-1 text-[11.5px] text-gray-300 transition-colors hover:text-white'
              >
                <span>{rawExpanded ? '收起' : '展开'}</span>
                {rawExpanded ? (
                  <ChevronUp className='size-3.5' />
                ) : (
                  <ChevronDown className='size-3.5' />
                )}
              </button>
            </div>
            {rawExpanded &&
              (rawResponse !== null ? (
                <JsonView
                  title='SSE / JSON Frame'
                  value={rawResponse}
                  className='rounded-none border-0'
                />
              ) : (
                <div className='font-mono-tabular px-4 py-3.5 text-[11.5px] leading-[19px] text-gray-400'>
                  发送请求后将在此捕获原始 SSE 分帧或完整协议 JSON 负载。
                </div>
              ))}
          </div>
        </div>
      </section>
    </PageLayout>
  )
}
