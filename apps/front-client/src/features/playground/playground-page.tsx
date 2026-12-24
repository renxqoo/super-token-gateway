import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { keysApi, marketplaceApi } from '@/api'
import {
  playgroundLabels,
  runPlayground,
  type PlaygroundTurn,
} from '@gateway/ai/playground'
import {
  isConversationalOperation,
  playgroundOperations,
  type PlaygroundOperation,
} from '@gateway/ai/values'
import { publicInferenceDisplayPath } from '@gateway/contracts/public-inference'
import { Columns2, KeyRound, Play, Square, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { type MarketplaceModel } from '@/api/marketplace'
import { describeError } from '@/lib/api-error'
import { useWorkspace } from '@/hooks/use-workspace'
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
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import {
  PlaygroundPresetsBar,
  type SavedPlaygroundPreset,
} from './playground-presets-bar'

type RoutingSuffix = '' | ':floor' | ':nitro' | ':thinking'

type MessageTurn = PlaygroundTurn & { reasoning?: string }

type RunResult = {
  output: string
  reasoning: string
  imageUrls?: string[]
  audioUrl?: string | null
  latencyMs?: number
  ttftMs?: number
  routedModel?: string
  requestId?: string
  cost?: string
  error?: string
  running: boolean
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

function playgroundModels(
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
  const options =
    compatible.length === 0
      ? models
      : [...compatible, ...models.filter((item) => !compatible.includes(item))]
  const defaultA = compatible[0]?.public_id ?? ''
  const modelA = selectedA ?? defaultA
  const targetA = modelA.trim() || defaultA
  const defaultB =
    compatible.find((item) => item.public_id !== targetA)?.public_id ?? defaultA
  const targetB = modelB.trim() || defaultB || targetA
  return { options, modelA, defaultA, defaultB, targetA, targetB }
}

function ModelPickerField({
  id,
  label,
  value,
  placeholder,
  models,
  onChange,
}: {
  id: string
  label: string
  value: string
  placeholder: string
  models: MarketplaceModel[]
  onChange: (next: string) => void
}) {
  const inCatalog = models.some((item) => item.public_id === value)
  const [customInputOpen, setCustomInputOpen] = useState(
    () => Boolean(value) && models.length > 0 && !inCatalog
  )
  const showCustomInput =
    models.length === 0 || customInputOpen || (Boolean(value) && !inCatalog)

  return (
    <div className='grid min-w-0 gap-1.5'>
      <div className='flex items-center justify-between gap-2'>
        <Label htmlFor={id}>{label}</Label>
        {models.length > 0 && (
          <Button
            type='button'
            variant='ghost'
            size='sm'
            className='h-6 px-2 text-[11px] text-[var(--text-muted)] hover:text-[var(--text-primary)]'
            onClick={() => {
              if (showCustomInput) {
                setCustomInputOpen(false)
                if (!inCatalog && models[0]) {
                  onChange(models[0].public_id)
                }
              } else {
                setCustomInputOpen(true)
              }
            }}
          >
            {showCustomInput ? '从目录选择' : '自定义模型 ID'}
          </Button>
        )}
      </div>
      {showCustomInput ? (
        <Input
          id={id}
          list='client-pg-models'
          value={value}
          placeholder={placeholder}
          onChange={(event) => onChange(event.target.value)}
        />
      ) : (
        <Select value={inCatalog ? value : ''} onValueChange={onChange}>
          <SelectTrigger
            id={id}
            aria-label={`选择在线${label}`}
            className='w-full min-w-0 [&>span]:truncate'
          >
            <SelectValue placeholder='从在线模型目录选择…' />
          </SelectTrigger>
          <SelectContent>
            {models.map((item) => (
              <SelectItem key={item.public_id} value={item.public_id}>
                <span>
                  {item.display_name || item.public_id}（{item.public_id}）
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
    </div>
  )
}

export function PlaygroundPage({
  initialModel,
  initialOperation,
}: {
  initialModel?: string
  initialOperation?: PlaygroundOperation
}) {
  const { orgId, isOrgAdmin, isPersonal } = useWorkspace()
  return (
    <OrgPlayground
      key={orgId ?? 'none'}
      orgId={orgId}
      isPersonal={isPersonal}
      canManagePresets={isOrgAdmin}
      initialModel={initialModel}
      initialOperation={initialOperation}
    />
  )
}

function OrgPlayground({
  orgId,
  isPersonal,
  canManagePresets,
  initialModel,
  initialOperation,
}: {
  orgId: string | null
  isPersonal: boolean
  canManagePresets: boolean
  initialModel?: string
  initialOperation?: PlaygroundOperation
}) {
  const queryClient = useQueryClient()

  const modelsQuery = useQuery({
    queryKey: ['client-models'],
    queryFn: () => marketplaceApi.listModels(),
  })
  const keysQuery = useQuery({
    queryKey: ['client-api-keys', orgId],
    queryFn: () => keysApi.list(orgId!),
    enabled: Boolean(orgId),
  })

  const [protocol, setProtocol] = useState<PlaygroundOperation>(
    initialOperation ?? 'chat'
  )
  const [selectedA, setModelA] = useState(initialModel || undefined)
  const [modelB, setModelB] = useState('')
  const [compareMode, setCompareMode] = useState(false)
  const [suffix, setSuffix] = useState<RoutingSuffix>('')
  const [apiKey, setApiKey] = useState('')
  const [systemPrompt, setSystemPrompt] = useState(
    'You are a concise, accurate AI engineering assistant.'
  )
  const [userPrompt, setUserPrompt] = useState(
    '用 3 点说明统一 AI 模型网关相比直连单厂商的核心优势。'
  )
  const [maxTokens, setMaxTokens] = useState('512')
  const [temperature, setTemperature] = useState('0.7')
  const [stream, setStream] = useState(true)
  const [history, setHistory] = useState<MessageTurn[]>([])

  const [paneA, setPaneA] = useState<RunResult>({
    output: '',
    reasoning: '',
    running: false,
  })
  const [paneB, setPaneB] = useState<RunResult>({
    output: '',
    reasoning: '',
    running: false,
  })

  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  const audioA = paneA.audioUrl
  const audioB = paneB.audioUrl
  useEffect(() => {
    if (audioA) return () => URL.revokeObjectURL(audioA)
  }, [audioA])
  useEffect(() => {
    if (audioB) return () => URL.revokeObjectURL(audioB)
  }, [audioB])

  const {
    options: modelOptions,
    modelA,
    defaultA,
    defaultB,
    targetA,
    targetB,
  } = playgroundModels(
    modelsQuery.data?.items ?? [],
    protocol,
    selectedA,
    modelB
  )

  const canStream = isConversationalOperation(protocol)
  const activeKeyCount = (keysQuery.data?.items ?? []).filter(
    (item) => item.enabled
  ).length

  async function runSingle(
    chosenModel: string,
    setter: React.Dispatch<React.SetStateAction<RunResult>>,
    signal: AbortSignal
  ): Promise<string> {
    const routedInput = canStream ? `${chosenModel}${suffix}` : chosenModel
    setter({ output: '', reasoning: '', running: true })
    let requestId: string | undefined
    try {
      const result = await runPlayground({
        operation: protocol,
        model: routedInput,
        apiKey: apiKey.trim(),
        systemPrompt,
        history: compareMode || !canStream ? [] : history,
        userPrompt,
        maxTokens,
        temperature,
        stream,
        signal,
        send: (input, abort) =>
          marketplaceApi.invokePlayground(orgId!, input, abort),
        onResponse: (meta) => {
          requestId = meta.requestId
          setter((previous) => ({ ...previous, ...meta }))
        },
        onProgress: (progress) =>
          setter((previous) => ({
            ...previous,
            output: progress.text,
            reasoning: progress.reasoning,
            ttftMs: progress.ttftMs,
          })),
      })
      signal.throwIfAborted()
      setter({
        ...result.meta,
        latencyMs: result.elapsedMs,
        output: result.text,
        reasoning: result.reasoning,
        ttftMs: result.ttftMs,
        imageUrls: result.imageUrls,
        audioUrl: result.audio ? URL.createObjectURL(result.audio) : null,
        running: false,
      })
      return result.audio ? '' : result.text
    } catch (err) {
      setter((previous) => ({
        ...previous,
        requestId,
        ...(!signal.aborted ? { error: describeError(err).message } : {}),
        running: false,
      }))
      return ''
    }
  }

  const scopeLabel = isPersonal ? '个人账户' : '组织'
  const apiKeyFieldLabel = isPersonal
    ? '个人 API Key（必填）'
    : '组织 API Key（必填）'

  async function handleRun() {
    if (abortRef.current) return
    if (!orgId) {
      toast.error(`当前没有可用的${scopeLabel}工作空间`)
      return
    }
    if (!apiKey.trim()) {
      toast.error(`请先填写属于当前${scopeLabel}的 API Key（sk_live_...）`)
      return
    }
    if (!targetA) {
      toast.error('请选择或填写模型')
      return
    }
    if (!userPrompt.trim()) {
      toast.error('请输入提示词')
      return
    }
    const controller = new AbortController()
    abortRef.current = controller
    const tasks: Promise<string>[] = [
      runSingle(targetA, setPaneA, controller.signal),
    ]
    if (compareMode && canStream) {
      tasks.push(runSingle(targetB, setPaneB, controller.signal))
    }
    try {
      const [replyA] = await Promise.all(tasks)
      if (!controller.signal.aborted && !compareMode && canStream && replyA) {
        setHistory((prev) => [
          ...prev,
          { role: 'user', content: userPrompt },
          { role: 'assistant', content: replyA },
        ])
      }
    } finally {
      abortRef.current = null
      void queryClient.invalidateQueries({ queryKey: ['client-wallet'] })
      void queryClient.invalidateQueries({
        queryKey: ['client-usage-summary'],
      })
    }
  }

  const running = paneA.running || paneB.running

  return (
    <PageLayout
      title='交互式 Playground'
      description='支持四大对话协议、多模态图像/视频/语音/音乐生成与双模型实时流式对比，通过当前组织安全代理直连网关。'
      actions={
        <div className='flex flex-wrap gap-2'>
          {canStream && (
            <Button
              size='sm'
              variant={compareMode ? 'secondary' : 'outline'}
              onClick={() => setCompareMode((prev) => !prev)}
            >
              <Columns2 /> {compareMode ? '已开启双模型对比' : '双模型对比'}
            </Button>
          )}
          {history.length > 0 && (
            <Button size='sm' variant='ghost' onClick={() => setHistory([])}>
              <Trash2 /> 清空对话（{history.length / 2} 轮）
            </Button>
          )}
        </div>
      }
    >
      {keysQuery.isSuccess && activeKeyCount === 0 && (
        <Alert>
          <KeyRound className='size-4' />
          <AlertTitle>当前{scopeLabel}尚未创建可用 API Key</AlertTitle>
          <AlertDescription className='flex flex-wrap items-center justify-between gap-2'>
            <span>
              Playground 代理要求提供归属当前{scopeLabel}的启用中 API
              Key（sk_live_...）。
            </span>
            <Button size='sm' variant='outline' asChild>
              <Link to='/keys'>前往创建 API Key</Link>
            </Button>
          </AlertDescription>
        </Alert>
      )}

      <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-[380px_minmax(0,1fr)]'>
        <SectionCard title='参数配置' className='min-w-0'>
          <div className='grid min-w-0 gap-3.5'>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='cpg-key'>{apiKeyFieldLabel}</Label>
              <Input
                id='cpg-key'
                type='password'
                autoComplete='new-password'
                spellCheck={false}
                placeholder='sk_live_...'
                value={apiKey}
                onChange={(event) => setApiKey(event.target.value)}
              />
              <p className='text-[11px] text-[var(--text-muted)]'>
                仅保存在当前页面内存中用于本次代理调用，不会写入本地存储。
              </p>
            </div>
            <div className='grid min-w-0 gap-1.5'>
              <Label htmlFor='cpg-protocol'>协议 / 模态</Label>
              <Select
                value={protocol}
                onValueChange={(v) => setProtocol(v as PlaygroundOperation)}
              >
                <SelectTrigger
                  id='cpg-protocol'
                  className='w-full min-w-0 [&>span]:truncate'
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {playgroundOperations.map((key) => (
                    <SelectItem key={key} value={key}>
                      {`${playgroundLabels[key]} (${publicInferenceDisplayPath(key)})`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <ModelPickerField
              id='cpg-model-a'
              label={compareMode && canStream ? '模型 A' : '模型'}
              value={modelA}
              placeholder={defaultA || '输入自定义模型 ID'}
              models={modelOptions}
              onChange={setModelA}
            />
            <datalist id='client-pg-models'>
              {modelOptions.map((item) => (
                <option key={item.public_id} value={item.public_id} />
              ))}
            </datalist>
            {compareMode && canStream && (
              <ModelPickerField
                id='cpg-model-b'
                label='模型 B'
                value={modelB}
                placeholder={defaultB || targetA || '输入对比模型 ID'}
                models={modelOptions}
                onChange={setModelB}
              />
            )}
            <PlaygroundPresetsBar
              orgId={orgId}
              isPersonal={isPersonal}
              canManage={canManagePresets}
              currentState={{
                protocol,
                model: modelA,
                suffix,
                maxTokens,
                temperature,
                stream,
                systemPrompt,
                userPrompt,
              }}
              onLoadPreset={(preset: SavedPlaygroundPreset) => {
                setProtocol(preset.protocol)
                if (preset.model) setModelA(preset.model)
                setSuffix(preset.suffix)
                setMaxTokens(preset.maxTokens)
                setTemperature(preset.temperature)
                setStream(preset.stream)
                setSystemPrompt(preset.systemPrompt)
                if (preset.userPrompt) setUserPrompt(preset.userPrompt)
              }}
            />
            {canStream && (
              <>
                <div className='grid gap-1.5'>
                  <Label htmlFor='cpg-suffix'>路由策略后缀</Label>
                  <Select
                    value={suffix || 'none'}
                    onValueChange={(v) =>
                      setSuffix(v === 'none' ? '' : (v as RoutingSuffix))
                    }
                  >
                    <SelectTrigger id='cpg-suffix' className='w-full'>
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectItem value='none'>默认路由</SelectItem>
                      <SelectItem value=':floor'>
                        最低价优先（:floor）
                      </SelectItem>
                      <SelectItem value=':nitro'>
                        最高吞吐优先（:nitro）
                      </SelectItem>
                      <SelectItem value=':thinking'>
                        启用思考模式（:thinking）
                      </SelectItem>
                    </SelectContent>
                  </Select>
                </div>
                <div className='grid grid-cols-2 gap-3'>
                  <div className='grid gap-1.5'>
                    <Label htmlFor='cpg-max'>最大 Token</Label>
                    <Input
                      id='cpg-max'
                      value={maxTokens}
                      onChange={(event) => setMaxTokens(event.target.value)}
                    />
                  </div>
                  <div className='grid gap-1.5'>
                    <Label htmlFor='cpg-temp'>Temperature</Label>
                    <Input
                      id='cpg-temp'
                      value={temperature}
                      onChange={(event) => setTemperature(event.target.value)}
                    />
                  </div>
                </div>
                <div className='flex items-center justify-between rounded-md border px-3 py-2'>
                  <Label htmlFor='cpg-stream'>流式输出（SSE）</Label>
                  <Switch
                    id='cpg-stream'
                    checked={stream}
                    onCheckedChange={setStream}
                  />
                </div>
              </>
            )}
            {(canStream || protocol === 'rerank') && (
              <div className='grid gap-1.5'>
                <Label htmlFor='cpg-sys'>
                  {protocol === 'rerank'
                    ? '候选文档（每行一条）'
                    : '系统提示词'}
                </Label>
                <Textarea
                  id='cpg-sys'
                  rows={3}
                  value={systemPrompt}
                  onChange={(event) => setSystemPrompt(event.target.value)}
                />
              </div>
            )}
          </div>
        </SectionCard>

        <div className='min-w-0 space-y-4'>
          <SectionCard title='提示词输入'>
            <div className='space-y-3'>
              <Textarea
                aria-label='用户输入'
                rows={4}
                value={userPrompt}
                onChange={(event) => setUserPrompt(event.target.value)}
                placeholder='输入你的测试消息或生成提示词…'
              />
              <div className='flex gap-2'>
                <Button disabled={running} onClick={() => void handleRun()}>
                  <Play /> {running ? '生成中…' : '发送请求'}
                </Button>
                {running && (
                  <Button
                    variant='outline'
                    onClick={() => abortRef.current?.abort()}
                  >
                    <Square /> 停止
                  </Button>
                )}
              </div>
            </div>
          </SectionCard>

          <div
            className={
              compareMode && canStream
                ? 'grid grid-cols-1 gap-4 md:grid-cols-2'
                : 'grid grid-cols-1 gap-4'
            }
          >
            {[
              {
                title:
                  compareMode && canStream
                    ? `模型 A：${targetA || '未选择'}`
                    : '模型响应',
                result: paneA,
              },
              ...(compareMode && canStream
                ? [
                    {
                      title: `模型 B：${targetB || '未选择'}`,
                      result: paneB,
                    },
                  ]
                : []),
            ].map(({ title, result }) => (
              <SectionCard
                key={title}
                title={title}
                className='min-w-0 wrap-anywhere'
              >
                <div className='space-y-3'>
                  <div className='flex flex-wrap gap-1.5'>
                    {result.ttftMs !== undefined && (
                      <Badge variant='outline'>TTFT {result.ttftMs} ms</Badge>
                    )}
                    {result.latencyMs !== undefined && (
                      <Badge variant='outline'>
                        总耗时 {result.latencyMs} ms
                      </Badge>
                    )}
                    {result.routedModel && (
                      <Badge
                        variant='secondary'
                        className='max-w-full whitespace-normal'
                      >
                        {result.routedModel}
                      </Badge>
                    )}
                    {result.cost && (
                      <Badge variant='outline'>费用 {result.cost}</Badge>
                    )}
                    {result.requestId && (
                      <Badge variant='outline' className='font-mono'>
                        {result.requestId.slice(0, 10)}
                      </Badge>
                    )}
                  </div>
                  {result.error && (
                    <Alert variant='destructive'>
                      <AlertTitle>调用失败</AlertTitle>
                      <AlertDescription className='break-all'>
                        {result.error}
                      </AlertDescription>
                    </Alert>
                  )}
                  {result.reasoning && (
                    <details className='rounded-md border bg-muted/40 p-3'>
                      <summary className='cursor-pointer text-xs font-medium text-muted-foreground'>
                        思考过程（Reasoning / Thinking）
                      </summary>
                      <pre className='mt-2 text-xs whitespace-pre-wrap'>
                        {result.reasoning}
                      </pre>
                    </details>
                  )}
                  {result.imageUrls && result.imageUrls.length > 0 && (
                    <div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
                      {result.imageUrls.map((url, idx) => (
                        <img
                          key={idx}
                          src={url}
                          alt={`生成图像 ${idx + 1}`}
                          className='w-full rounded-md border object-cover'
                        />
                      ))}
                    </div>
                  )}
                  {result.audioUrl && (
                    <audio controls src={result.audioUrl} className='w-full'>
                      您的浏览器不支持音频播放。
                    </audio>
                  )}
                  <div className='min-h-40 rounded-md border bg-muted/20 p-4 text-sm whitespace-pre-wrap'>
                    {result.output ||
                      (result.running
                        ? '等待流式输出…'
                        : '填写 API Key 并发送提示词以查看实时输出。')}
                  </div>
                </div>
              </SectionCard>
            ))}
          </div>
        </div>
      </div>
    </PageLayout>
  )
}
