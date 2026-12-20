import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { marketplaceApi } from '@/api'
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
import { Columns2, Play, Save, Square, Trash2, X } from 'lucide-react'
import { toast } from 'sonner'
import { type MarketplaceModel, type PlaygroundPreset } from '@/api/marketplace'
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

function playgroundModels(
  models: MarketplaceModel[],
  protocol: PlaygroundOperation,
  selectedA: string | undefined,
  modelB: string
) {
  const compatible = models.filter((item) => item.operations.includes(protocol))
  const options =
    compatible.length === 0
      ? models
      : [
          ...compatible,
          ...models.filter((item) => !item.operations.includes(protocol)),
        ]
  const defaultA = compatible[0]?.name ?? ''
  const modelA = selectedA ?? defaultA
  const targetA = modelA.trim() || defaultA
  const defaultB =
    compatible.find((item) => item.name !== targetA)?.name ?? defaultA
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
  const matchedOption = models.some((item) => item.name === value) ? value : ''

  return (
    <div className='grid min-w-0 gap-1.5'>
      <Label htmlFor={id}>{label}</Label>
      {models.length > 0 && (
        <Select value={matchedOption} onValueChange={onChange}>
          <SelectTrigger
            aria-label={`选择在线${label}`}
            className='w-full min-w-0 [&>span]:truncate'
          >
            <SelectValue placeholder='从在线模型目录选择…' />
          </SelectTrigger>
          <SelectContent>
            {models.map((item) => (
              <SelectItem key={item.name} value={item.name}>
                <span>
                  {item.display_name || item.name}（{item.name}）
                </span>
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      <Input
        id={id}
        list='client-pg-models'
        value={value}
        placeholder={placeholder}
        onChange={(event) => onChange(event.target.value)}
      />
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
  const { billingAccountId, org } = useWorkspace()
  return (
    <AccountPlayground
      key={billingAccountId}
      accountId={billingAccountId}
      role={org?.role ?? 'VIEWER'}
      initialModel={initialModel}
      initialOperation={initialOperation}
    />
  )
}

function AccountPlayground({
  accountId,
  role,
  initialModel,
  initialOperation,
}: {
  accountId: string | null
  role: string
  initialModel?: string
  initialOperation?: PlaygroundOperation
}) {
  const queryClient = useQueryClient()
  const canInvoke = ['OWNER', 'ADMIN', 'DEVELOPER'].includes(role)

  const modelsQuery = useQuery({
    queryKey: ['client-models', accountId],
    queryFn: () =>
      marketplaceApi.listModels({
        billing_account_id: accountId ?? undefined,
      }),
  })
  const prefsQuery = useQuery({
    queryKey: ['client-preferences', accountId],
    queryFn: () => marketplaceApi.getPreferences(accountId!),
    enabled: Boolean(accountId),
  })

  const [protocol, setProtocol] = useState<PlaygroundOperation>(
    initialOperation ?? 'chat'
  )
  const [selectedA, setModelA] = useState(initialModel || undefined)
  const [modelB, setModelB] = useState('')
  const [compareMode, setCompareMode] = useState(false)
  const [suffix, setSuffix] = useState<RoutingSuffix>('')
  const [customApiKey, setCustomApiKey] = useState('')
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
  const [presetName, setPresetName] = useState('')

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
  useEffect(() => {
    if (audioA) return () => URL.revokeObjectURL(audioA)
  }, [audioA])
  useEffect(() => {
    if (audioB) return () => URL.revokeObjectURL(audioB)
  }, [audioB])

  const savePresetMutation = useMutation({
    mutationFn: (presets: PlaygroundPreset[]) =>
      marketplaceApi.updatePreferences(accountId!, {
        playground_presets: presets,
      }),
    onSuccess: () => {
      toast.success('预设列表已更新')
      setPresetName('')
      void queryClient.invalidateQueries({ queryKey: ['client-preferences'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  const canStream = isConversationalOperation(protocol)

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
        apiKey: customApiKey,
        systemPrompt,
        history: compareMode || !canStream ? [] : history,
        userPrompt,
        maxTokens,
        temperature,
        stream,
        signal,
        send: (input, abort) =>
          marketplaceApi.invokePlayground(accountId!, input, abort),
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

  async function handleRun() {
    if (abortRef.current) return
    if (!accountId) {
      toast.error('当前没有可用的计费账户')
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
  const presets = prefsQuery.data?.playground_presets ?? []

  return (
    <PageLayout
      title='交互式 Playground'
      description='支持四大对话协议、多模态图像/视频/语音/音乐生成、双模型实时流式对比、思考过程折叠与路由后缀。'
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
      {!canInvoke && (
        <Alert>
          <AlertTitle>只读权限提示</AlertTitle>
          <AlertDescription>
            当前角色（{role}）无权调用 Playground
            推理接口，请联系组织管理员升级为 DEVELOPER 或更高角色。
          </AlertDescription>
        </Alert>
      )}
      <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-[380px_minmax(0,1fr)]'>
        <SectionCard title='参数配置' className='min-w-0'>
          <div className='grid min-w-0 gap-3'>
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
              placeholder={defaultA || '选择或输入模型名'}
              models={modelOptions}
              onChange={setModelA}
            />
            <datalist id='client-pg-models'>
              {modelOptions.map((item) => (
                <option key={item.name} value={item.name} />
              ))}
            </datalist>
            {compareMode && canStream && (
              <ModelPickerField
                id='cpg-model-b'
                label='模型 B'
                value={modelB}
                placeholder={defaultB || targetA || '对比模型名'}
                models={modelOptions}
                onChange={setModelB}
              />
            )}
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
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-key'>自定义 API Key（留空自动鉴权）</Label>
              <Input
                id='cpg-key'
                type='password'
                placeholder='留空使用会话临时凭证'
                value={customApiKey}
                onChange={(event) => setCustomApiKey(event.target.value)}
              />
            </div>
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

            {canInvoke && (
              <div className='space-y-2 border-t pt-3'>
                <Label>保存/加载预设</Label>
                <div className='flex gap-2'>
                  <Input
                    placeholder='预设名称'
                    value={presetName}
                    onChange={(event) => setPresetName(event.target.value)}
                  />
                  <Button
                    size='sm'
                    variant='outline'
                    disabled={
                      !accountId ||
                      !targetA ||
                      !presetName.trim() ||
                      savePresetMutation.isPending
                    }
                    onClick={() => {
                      const parsedTemp = Number(temperature)
                      const next: PlaygroundPreset = {
                        id: crypto.randomUUID(),
                        name: presetName.trim(),
                        protocol,
                        model: targetA,
                        system_prompt: systemPrompt,
                        temperature: Number.isFinite(parsedTemp)
                          ? parsedTemp
                          : 0.7,
                        max_tokens: Number(maxTokens) || 512,
                      }
                      savePresetMutation.mutate([next, ...presets].slice(0, 30))
                    }}
                  >
                    <Save /> 保存
                  </Button>
                </div>
                {presets.length > 0 && (
                  <div className='flex flex-wrap gap-1.5'>
                    {presets.map((preset) => (
                      <Badge
                        key={preset.id}
                        variant='secondary'
                        className='gap-1 pr-1'
                      >
                        <button
                          type='button'
                          className='cursor-pointer'
                          onClick={() => {
                            setProtocol(preset.protocol)
                            setModelA(preset.model)
                            setSystemPrompt(preset.system_prompt)
                            setTemperature(String(preset.temperature))
                            setMaxTokens(String(preset.max_tokens))
                          }}
                        >
                          {preset.name}
                        </button>
                        <button
                          type='button'
                          aria-label={`删除预设 ${preset.name}`}
                          className='rounded-sm p-0.5 hover:bg-muted'
                          onClick={() =>
                            savePresetMutation.mutate(
                              presets.filter((p) => p.id !== preset.id)
                            )
                          }
                        >
                          <X className='size-3' />
                        </button>
                      </Badge>
                    ))}
                  </div>
                )}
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
                <Button
                  disabled={running || !canInvoke}
                  onClick={() => void handleRun()}
                >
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
                        : '发送提示词以查看实时输出。')}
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
