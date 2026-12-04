import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { marketplaceApi } from '@/api'
import { Columns2, Play, Save, Square, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { clientApiOrigin } from '@/api/client'
import { type PlaygroundPreset } from '@/api/marketplace'
import { type JsonObject } from '@/api/shared'
import { useAuthStore } from '@/stores/auth-store'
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

type Protocol = 'chat' | 'responses' | 'messages' | 'gemini'
type RoutingSuffix = '' | ':floor' | ':nitro'

type MessageTurn = {
  role: 'user' | 'assistant'
  content: string
  reasoning?: string
}

type RunResult = {
  output: string
  reasoning: string
  latencyMs?: number
  ttftMs?: number
  routedModel?: string
  requestId?: string
  error?: string
  running: boolean
}

const protocolLabels: Record<Protocol, string> = {
  chat: 'OpenAI Chat (/v1/chat/completions)',
  responses: 'OpenAI Responses (/v1/responses)',
  messages: 'Anthropic Messages (/v1/messages)',
  gemini: 'Google Gemini (/v1beta/models/:model)',
}

function buildPayload(params: {
  protocol: Protocol
  model: string
  systemPrompt: string
  history: MessageTurn[]
  userPrompt: string
  maxTokens: number
  temperature: number
  stream: boolean
}): JsonObject {
  const {
    protocol,
    model,
    systemPrompt,
    history,
    userPrompt,
    maxTokens,
    temperature,
    stream,
  } = params
  const turns = [
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user' as const, content: userPrompt },
  ]
  if (protocol === 'responses') {
    return {
      model,
      ...(systemPrompt ? { instructions: systemPrompt } : {}),
      input: turns.map((t) => ({ role: t.role, content: t.content })),
      max_output_tokens: maxTokens,
      temperature,
      stream,
    }
  }
  if (protocol === 'messages') {
    return {
      model,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: turns,
      max_tokens: maxTokens,
      temperature,
      stream,
    }
  }
  if (protocol === 'gemini') {
    return {
      ...(systemPrompt
        ? { systemInstruction: { parts: [{ text: systemPrompt }] } }
        : {}),
      contents: turns.map((t) => ({
        role: t.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: t.content }],
      })),
      generationConfig: {
        maxOutputTokens: maxTokens,
        temperature,
      },
      stream,
    }
  }
  return {
    model,
    messages: [
      ...(systemPrompt ? [{ role: 'system', content: systemPrompt }] : []),
      ...turns,
    ],
    max_tokens: maxTokens,
    temperature,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  }
}

function extractUnary(protocol: Protocol, data: JsonObject) {
  if (protocol === 'chat') {
    const choices = Array.isArray(data.choices) ? data.choices : []
    const msg = (choices[0] as Record<string, unknown> | undefined)?.message as
      Record<string, unknown> | undefined
    return {
      text: typeof msg?.content === 'string' ? msg.content : '',
      reasoning:
        typeof msg?.reasoning_content === 'string' ? msg.reasoning_content : '',
    }
  }
  if (protocol === 'responses') {
    const output = Array.isArray(data.output) ? data.output : []
    const texts: string[] = []
    const thoughts: string[] = []
    for (const item of output) {
      const obj = item as Record<string, unknown>
      if (obj.type === 'reasoning' && Array.isArray(obj.summary)) {
        for (const s of obj.summary) {
          const t = (s as Record<string, unknown>).text
          if (typeof t === 'string') thoughts.push(t)
        }
      }
      if (obj.type === 'message' && Array.isArray(obj.content)) {
        for (const p of obj.content) {
          const t = (p as Record<string, unknown>).text
          if (typeof t === 'string') texts.push(t)
        }
      }
    }
    return { text: texts.join(''), reasoning: thoughts.join('\n') }
  }
  if (protocol === 'messages') {
    const content = Array.isArray(data.content) ? data.content : []
    const texts: string[] = []
    const thoughts: string[] = []
    for (const block of content) {
      const b = block as Record<string, unknown>
      if (b.type === 'text' && typeof b.text === 'string') texts.push(b.text)
      if (b.type === 'thinking' && typeof b.thinking === 'string')
        thoughts.push(b.thinking)
    }
    return { text: texts.join(''), reasoning: thoughts.join('\n') }
  }
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const content = (candidates[0] as Record<string, unknown> | undefined)
    ?.content as Record<string, unknown> | undefined
  const parts = Array.isArray(content?.parts) ? content.parts : []
  const texts: string[] = []
  const thoughts: string[] = []
  for (const part of parts) {
    const p = part as Record<string, unknown>
    if (typeof p.text === 'string') {
      if (p.thought === true) thoughts.push(p.text)
      else texts.push(p.text)
    }
  }
  return { text: texts.join(''), reasoning: thoughts.join('\n') }
}

function extractDelta(protocol: Protocol, payload: Record<string, unknown>) {
  if (protocol === 'chat') {
    const choices = Array.isArray(payload.choices) ? payload.choices : []
    const delta = (choices[0] as Record<string, unknown> | undefined)?.delta as
      Record<string, unknown> | undefined
    return {
      text: typeof delta?.content === 'string' ? delta.content : '',
      reasoning:
        typeof delta?.reasoning_content === 'string'
          ? delta.reasoning_content
          : '',
    }
  }
  if (protocol === 'responses') {
    if (
      payload.type === 'response.output_text.delta' &&
      typeof payload.delta === 'string'
    )
      return { text: payload.delta, reasoning: '' }
    if (
      (payload.type === 'response.reasoning_summary_text.delta' ||
        payload.type === 'response.reasoning_text.delta') &&
      typeof payload.delta === 'string'
    )
      return { text: '', reasoning: payload.delta }
    return { text: '', reasoning: '' }
  }
  if (protocol === 'messages') {
    if (payload.type === 'content_block_delta') {
      const delta = payload.delta as Record<string, unknown> | undefined
      if (delta?.type === 'text_delta' && typeof delta.text === 'string')
        return { text: delta.text, reasoning: '' }
      if (
        delta?.type === 'thinking_delta' &&
        typeof delta.thinking === 'string'
      )
        return { text: '', reasoning: delta.thinking }
    }
    return { text: '', reasoning: '' }
  }
  return extractUnary('gemini', payload)
}

export function PlaygroundPage({ initialModel }: { initialModel?: string }) {
  const { billingAccountId } = useWorkspace()
  return (
    <AccountPlayground
      key={billingAccountId}
      accountId={billingAccountId}
      initialModel={initialModel}
    />
  )
}

function AccountPlayground({
  accountId,
  initialModel,
}: {
  accountId: string | null
  initialModel?: string
}) {
  const queryClient = useQueryClient()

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

  const modelOptions = modelsQuery.data?.items ?? []
  const [protocol, setProtocol] = useState<Protocol>('chat')
  const [modelA, setModelA] = useState(initialModel ?? '')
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

  const savePresetMutation = useMutation({
    mutationFn: (presets: PlaygroundPreset[]) =>
      marketplaceApi.updatePreferences(accountId!, {
        playground_presets: presets,
      }),
    onSuccess: () => {
      toast.success('预设已保存')
      setPresetName('')
      void queryClient.invalidateQueries({ queryKey: ['client-preferences'] })
    },
    onError: (err) => toast.error(describeError(err).message),
  })

  async function runSingle(
    chosenModel: string,
    setter: React.Dispatch<React.SetStateAction<RunResult>>,
    signal: AbortSignal
  ): Promise<string> {
    const routedInput = `${chosenModel}${suffix}`
    setter({ output: '', reasoning: '', running: true })
    const body = buildPayload({
      protocol,
      model: routedInput,
      systemPrompt: systemPrompt.trim(),
      history: compareMode ? [] : history,
      userPrompt,
      maxTokens: Math.max(1, Number(maxTokens) || 512),
      temperature: Number.isFinite(Number(temperature))
        ? Number(temperature)
        : 0.7,
      stream,
    })

    const started = performance.now()
    if (!stream) {
      try {
        const { data } = await marketplaceApi.invokePlayground(
          accountId!,
          {
            protocol,
            model: routedInput,
            ...(customApiKey.trim() ? { api_key: customApiKey.trim() } : {}),
            body,
          },
          signal
        )
        const extracted = extractUnary(protocol, data)
        setter({
          output: extracted.text,
          reasoning: extracted.reasoning,
          latencyMs: Math.round(performance.now() - started),
          running: false,
        })
        return extracted.text
      } catch (err) {
        setter({
          output: '',
          reasoning: '',
          error: signal.aborted ? undefined : describeError(err).message,
          running: false,
        })
        return ''
      }
    }

    try {
      const token = useAuthStore.getState().session?.accessToken
      const resp = await fetch(
        `${clientApiOrigin}/api/v1/billing-accounts/${encodeURIComponent(accountId!)}/playground/invoke`,
        {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            ...(token ? { authorization: `Bearer ${token}` } : {}),
          },
          body: JSON.stringify({
            protocol,
            model: routedInput,
            ...(customApiKey.trim() ? { api_key: customApiKey.trim() } : {}),
            body,
          }),
          signal,
        }
      )
      const requestId = resp.headers.get('x-request-id') ?? undefined
      const routedModel =
        resp.headers.get('x-gateway-routed-model') ?? undefined
      if (!resp.ok) {
        const errText = await resp.text()
        setter({
          output: '',
          reasoning: '',
          error: `HTTP ${resp.status}: ${errText.slice(0, 400)}`,
          requestId,
          running: false,
        })
        return ''
      }
      if (!resp.body) {
        setter({
          output: '',
          reasoning: '',
          error: '响应流为空',
          running: false,
        })
        return ''
      }
      if (!resp.headers.get('content-type')?.startsWith('text/event-stream')) {
        await resp.body.cancel()
        setter({
          output: '',
          reasoning: '',
          error: '网关未返回 SSE 响应',
          requestId,
          running: false,
        })
        return ''
      }
      const reader = resp.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      let accText = ''
      let accReason = ''
      let ttftMs: number | undefined
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const raw of lines) {
          const line = raw.trim()
          if (!line.startsWith('data:')) continue
          const dataStr = line.slice(5).trim()
          if (!dataStr || dataStr === '[DONE]') continue
          try {
            const parsed = JSON.parse(dataStr) as Record<string, unknown>
            const delta = extractDelta(protocol, parsed)
            if (delta.text || delta.reasoning) {
              if (ttftMs === undefined)
                ttftMs = Math.round(performance.now() - started)
              accText += delta.text
              accReason += delta.reasoning
              setter({
                output: accText,
                reasoning: accReason,
                ttftMs,
                requestId,
                routedModel,
                running: true,
              })
            }
          } catch {
            continue
          }
        }
      }
      setter({
        output: accText,
        reasoning: accReason,
        ttftMs,
        latencyMs: Math.round(performance.now() - started),
        requestId,
        routedModel,
        running: false,
      })
      return accText
    } catch (err) {
      if (!signal.aborted) {
        setter({
          output: '',
          reasoning: '',
          error: describeError(err).message,
          running: false,
        })
      } else {
        setter((prev) => ({ ...prev, running: false }))
      }
      return ''
    }
  }

  async function handleRun() {
    if (abortRef.current) return
    if (!accountId) {
      toast.error('当前没有可用的计费账户')
      return
    }
    const targetA = modelA.trim() || modelOptions[0]?.name || ''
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
    if (compareMode) {
      const targetB =
        modelB.trim() ||
        modelOptions[1]?.name ||
        modelOptions[0]?.name ||
        targetA
      tasks.push(runSingle(targetB, setPaneB, controller.signal))
    }
    const [replyA] = await Promise.all(tasks)
    if (!controller.signal.aborted && !compareMode && replyA) {
      setHistory((prev) => [
        ...prev,
        { role: 'user', content: userPrompt },
        { role: 'assistant', content: replyA },
      ])
    }
    abortRef.current = null
  }

  const running = paneA.running || paneB.running
  const presets = prefsQuery.data?.playground_presets ?? []

  return (
    <PageLayout
      title='交互式 Playground'
      description='支持四大协议无缝切换、双模型实时流式对比、思考过程折叠、OpenRouter 路由后缀与预设保存。'
      actions={
        <div className='flex flex-wrap gap-2'>
          <Button
            size='sm'
            variant={compareMode ? 'secondary' : 'outline'}
            onClick={() => setCompareMode((prev) => !prev)}
          >
            <Columns2 /> {compareMode ? '已开启双模型对比' : '双模型对比'}
          </Button>
          {history.length > 0 && (
            <Button size='sm' variant='ghost' onClick={() => setHistory([])}>
              <Trash2 /> 清空对话（{history.length / 2} 轮）
            </Button>
          )}
        </div>
      }
    >
      <div className='grid items-start gap-6 lg:grid-cols-12'>
        <SectionCard title='参数配置' className='lg:col-span-4'>
          <div className='grid gap-3'>
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-protocol'>协议</Label>
              <Select
                value={protocol}
                onValueChange={(v) => setProtocol(v as Protocol)}
              >
                <SelectTrigger id='cpg-protocol'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {(Object.keys(protocolLabels) as Protocol[]).map((key) => (
                    <SelectItem key={key} value={key}>
                      {protocolLabels[key]}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-model-a'>
                {compareMode ? '模型 A' : '模型'}
              </Label>
              <Input
                id='cpg-model-a'
                list='client-pg-models'
                value={modelA}
                placeholder={modelOptions[0]?.name ?? '选择或输入模型名'}
                onChange={(event) => setModelA(event.target.value)}
              />
              <datalist id='client-pg-models'>
                {modelOptions.map((item) => (
                  <option key={item.name} value={item.name} />
                ))}
              </datalist>
            </div>
            {compareMode && (
              <div className='grid gap-1.5'>
                <Label htmlFor='cpg-model-b'>模型 B</Label>
                <Input
                  id='cpg-model-b'
                  list='client-pg-models'
                  value={modelB}
                  placeholder={modelOptions[1]?.name ?? '对比模型名'}
                  onChange={(event) => setModelB(event.target.value)}
                />
              </div>
            )}
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-suffix'>路由策略后缀</Label>
              <Select
                value={suffix || 'none'}
                onValueChange={(v) =>
                  setSuffix(v === 'none' ? '' : (v as RoutingSuffix))
                }
              >
                <SelectTrigger id='cpg-suffix'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value='none'>默认路由</SelectItem>
                  <SelectItem value=':floor'>最低价优先（:floor）</SelectItem>
                  <SelectItem value=':nitro'>最高吞吐优先（:nitro）</SelectItem>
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
            <div className='grid gap-1.5'>
              <Label htmlFor='cpg-sys'>系统提示词</Label>
              <Textarea
                id='cpg-sys'
                rows={3}
                value={systemPrompt}
                onChange={(event) => setSystemPrompt(event.target.value)}
              />
            </div>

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
                    !presetName.trim() ||
                    savePresetMutation.isPending
                  }
                  onClick={() => {
                    const next: PlaygroundPreset = {
                      id: crypto.randomUUID(),
                      name: presetName.trim(),
                      protocol,
                      model: modelA.trim() || modelOptions[0]?.name || '',
                      system_prompt: systemPrompt,
                      temperature: Number(temperature) || 0.7,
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
                    </Badge>
                  ))}
                </div>
              )}
            </div>
          </div>
        </SectionCard>

        <div className='space-y-4 lg:col-span-8'>
          <SectionCard title='提示词输入'>
            <div className='space-y-3'>
              <Textarea
                aria-label='用户输入'
                rows={4}
                value={userPrompt}
                onChange={(event) => setUserPrompt(event.target.value)}
                placeholder='输入你的测试消息…'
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
            className={compareMode ? 'grid gap-4 md:grid-cols-2' : 'grid gap-4'}
          >
            {[
              {
                title: compareMode
                  ? `模型 A：${modelA || modelOptions[0]?.name || '未选择'}`
                  : '模型响应',
                result: paneA,
              },
              ...(compareMode
                ? [
                    {
                      title: `模型 B：${modelB || modelOptions[1]?.name || modelOptions[0]?.name || '未选择'}`,
                      result: paneB,
                    },
                  ]
                : []),
            ].map(({ title, result }) => (
              <SectionCard key={title} title={title}>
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
                      <Badge variant='secondary'>{result.routedModel}</Badge>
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
                  <div className='min-h-40 rounded-md border bg-muted/20 p-4 text-sm whitespace-pre-wrap'>
                    {result.output ||
                      (result.running
                        ? '等待流式首字输出…'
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
