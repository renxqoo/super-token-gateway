import { useEffect, useRef, useState } from 'react'
import { parityApi } from '@/api'
import { Play, Square } from 'lucide-react'
import { type JsonObject } from '@/api/shared'
import { useAuthStore } from '@/stores/auth-store'
import { describeError } from '@/lib/api-error'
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
import { JsonView } from '@/components/display/json-view'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import { useModels } from '@/features/shared/entity-options'

type Protocol = 'chat' | 'responses' | 'messages' | 'gemini'

const protocolOptions: { value: Protocol; label: string }[] = [
  { value: 'chat', label: 'OpenAI Chat Completions (/v1/chat/completions)' },
  { value: 'responses', label: 'OpenAI Responses (/v1/responses)' },
  { value: 'messages', label: 'Anthropic Messages (/v1/messages)' },
  { value: 'gemini', label: 'Google Gemini (/v1beta/models/:model)' },
]

function buildRequestBody(params: {
  protocol: Protocol
  model: string
  systemPrompt: string
  userPrompt: string
  maxTokens: number
  temperature: number
  stream: boolean
}): JsonObject {
  const {
    protocol,
    model,
    systemPrompt,
    userPrompt,
    maxTokens,
    temperature,
    stream,
  } = params
  if (protocol === 'responses') {
    return {
      model,
      ...(systemPrompt ? { instructions: systemPrompt } : {}),
      input: userPrompt,
      max_output_tokens: maxTokens,
      temperature,
      stream,
    }
  }
  if (protocol === 'messages') {
    return {
      model,
      ...(systemPrompt ? { system: systemPrompt } : {}),
      messages: [{ role: 'user', content: userPrompt }],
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
      contents: [{ role: 'user', parts: [{ text: userPrompt }] }],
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
      { role: 'user', content: userPrompt },
    ],
    max_tokens: maxTokens,
    temperature,
    stream,
    ...(stream ? { stream_options: { include_usage: true } } : {}),
  }
}

function extractTextFromJson(
  protocol: Protocol,
  data: JsonObject
): {
  text: string
  reasoning: string
} {
  if (protocol === 'chat') {
    const choices = Array.isArray(data.choices) ? data.choices : []
    const first = choices[0] as Record<string, unknown> | undefined
    const msg = first?.message as Record<string, unknown> | undefined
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
        for (const part of obj.content) {
          const p = part as Record<string, unknown>
          if (typeof p.text === 'string') texts.push(p.text)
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
      if (b.type === 'thinking' && typeof b.thinking === 'string') {
        thoughts.push(b.thinking)
      }
    }
    return { text: texts.join(''), reasoning: thoughts.join('\n') }
  }
  const candidates = Array.isArray(data.candidates) ? data.candidates : []
  const first = candidates[0] as Record<string, unknown> | undefined
  const content = first?.content as Record<string, unknown> | undefined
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

function extractStreamDelta(
  protocol: Protocol,
  payload: Record<string, unknown>
): { text: string; reasoning: string } {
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
    ) {
      return { text: payload.delta, reasoning: '' }
    }
    if (
      (payload.type === 'response.reasoning_summary_text.delta' ||
        payload.type === 'response.reasoning_text.delta') &&
      typeof payload.delta === 'string'
    ) {
      return { text: '', reasoning: payload.delta }
    }
    return { text: '', reasoning: '' }
  }
  if (protocol === 'messages') {
    if (payload.type === 'content_block_delta') {
      const delta = payload.delta as Record<string, unknown> | undefined
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        return { text: delta.text, reasoning: '' }
      }
      if (
        delta?.type === 'thinking_delta' &&
        typeof delta.thinking === 'string'
      ) {
        return { text: '', reasoning: delta.thinking }
      }
    }
    return { text: '', reasoning: '' }
  }
  return extractTextFromJson('gemini', payload)
}

export function AdminPlaygroundPage() {
  const models = useModels()
  const [protocol, setProtocol] = useState<Protocol>('chat')
  const [model, setModel] = useState('')
  const [apiKey, setApiKey] = useState('')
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
  const [rawResponse, setRawResponse] = useState<unknown>(null)
  const [meta, setMeta] = useState<{
    status?: number
    latencyMs?: string
    requestId?: string
    routedModel?: string
  }>({})
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)
  useEffect(() => () => abortRef.current?.abort(), [])

  async function run() {
    if (abortRef.current) return
    const chosenModel = model.trim() || models.options[0]?.value || ''
    if (!chosenModel) {
      setError('请选择或填写模型名称')
      return
    }
    if (!apiKey.trim()) {
      setError('请填写用于测试的推理 API Key（如 sk_...）')
      return
    }
    setRunning(true)
    setError(null)
    setOutput('')
    setReasoning('')
    setRawResponse(null)
    setMeta({})

    const body = buildRequestBody({
      protocol,
      model: chosenModel,
      systemPrompt: systemPrompt.trim(),
      userPrompt,
      maxTokens: Math.max(1, Number(maxTokens) || 512),
      temperature: Number.isFinite(Number(temperature))
        ? Number(temperature)
        : 0.7,
      stream,
    })

    const controller = new AbortController()
    abortRef.current = controller
    const { signal } = controller
    const started = performance.now()
    try {
      const input = {
        protocol,
        model: chosenModel,
        api_key: apiKey.trim(),
        body,
      }
      if (!stream) {
        const { data } = await parityApi.runPlayground(input, signal)
        const extracted = extractTextFromJson(protocol, data)
        setOutput(extracted.text)
        setReasoning(extracted.reasoning)
        setRawResponse(data)
        setMeta({
          status: 200,
          latencyMs: `${Math.round(performance.now() - started)} ms`,
        })
        return
      }

      const token = useAuthStore.getState().session?.accessToken
      const base = `${import.meta.env.VITE_ADMIN_API_ORIGIN ?? ''}/admin/v1`
      const response = await fetch(`${base}/playground/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
        body: JSON.stringify(input),
        signal,
      })
      setMeta({
        status: response.status,
        latencyMs: response.headers.get('x-playground-latency-ms')
          ? `${response.headers.get('x-playground-latency-ms')} ms`
          : `${Math.round(performance.now() - started)} ms`,
        requestId: response.headers.get('x-request-id') ?? undefined,
        routedModel:
          response.headers.get('x-gateway-routed-model') ?? undefined,
      })
      if (!response.ok) {
        const text = await response.text()
        setError(`HTTP ${response.status}: ${text.slice(0, 400)}`)
        return
      }
      if (!response.body) {
        setError('响应流为空')
        return
      }
      if (
        !response.headers.get('content-type')?.startsWith('text/event-stream')
      ) {
        await response.body.cancel()
        setError('网关未返回 SSE 响应')
        return
      }
      const reader = response.body.getReader()
      const decoder = new TextDecoder()
      let buffer = ''
      const events: unknown[] = []
      while (true) {
        const { value, done } = await reader.read()
        if (done) break
        buffer += decoder.decode(value, { stream: true })
        const lines = buffer.split('\n')
        buffer = lines.pop() ?? ''
        for (const rawLine of lines) {
          const line = rawLine.trim()
          if (!line.startsWith('data:')) continue
          const dataStr = line.slice(5).trim()
          if (!dataStr || dataStr === '[DONE]') continue
          try {
            const parsed = JSON.parse(dataStr) as Record<string, unknown>
            events.push(parsed)
            const delta = extractStreamDelta(protocol, parsed)
            if (delta.text) setOutput((prev) => prev + delta.text)
            if (delta.reasoning) setReasoning((prev) => prev + delta.reasoning)
          } catch {
            continue
          }
        }
      }
      setRawResponse(events)
      setMeta((prev) => ({
        ...prev,
        latencyMs: `${Math.round(performance.now() - started)} ms`,
      }))
    } catch (err) {
      if (!signal.aborted) {
        setError(describeError(err).message)
      }
    } finally {
      abortRef.current = null
      setRunning(false)
    }
  }

  return (
    <PageLayout
      title='协议调试台'
      description='直接通过 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 四种协议测试任意路由模型与跨协议转换。'
    >
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <SectionCard title='请求配置'>
          <div className='grid gap-4'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-protocol'>入口协议</Label>
              <Select
                value={protocol}
                onValueChange={(value) => setProtocol(value as Protocol)}
              >
                <SelectTrigger id='pg-protocol'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {protocolOptions.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-model'>模型名称（支持 :floor / :nitro）</Label>
              <Input
                id='pg-model'
                list='pg-model-list'
                value={model}
                placeholder={models.options[0]?.value ?? '例如 gpt-4o'}
                onChange={(event) => setModel(event.target.value)}
              />
              <datalist id='pg-model-list'>
                {models.options.map((option) => (
                  <option key={option.value} value={option.value} />
                ))}
              </datalist>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-apikey'>推理 API Key</Label>
              <Input
                id='pg-apikey'
                type='password'
                value={apiKey}
                placeholder='sk_...'
                onChange={(event) => setApiKey(event.target.value)}
              />
            </div>
            <div className='grid grid-cols-2 gap-3'>
              <div className='grid gap-1.5'>
                <Label htmlFor='pg-max-tokens'>最大输出 Token</Label>
                <Input
                  id='pg-max-tokens'
                  value={maxTokens}
                  onChange={(event) => setMaxTokens(event.target.value)}
                />
              </div>
              <div className='grid gap-1.5'>
                <Label htmlFor='pg-temp'>Temperature</Label>
                <Input
                  id='pg-temp'
                  value={temperature}
                  onChange={(event) => setTemperature(event.target.value)}
                />
              </div>
            </div>
            <div className='flex items-center justify-between rounded-md border px-3 py-2'>
              <Label htmlFor='pg-stream'>启用流式输出（SSE）</Label>
              <Switch
                id='pg-stream'
                checked={stream}
                onCheckedChange={setStream}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-system'>系统提示词</Label>
              <Textarea
                id='pg-system'
                rows={2}
                value={systemPrompt}
                onChange={(event) => setSystemPrompt(event.target.value)}
              />
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-user'>用户输入</Label>
              <Textarea
                id='pg-user'
                rows={4}
                value={userPrompt}
                onChange={(event) => setUserPrompt(event.target.value)}
              />
            </div>
            <div className='flex gap-2'>
              <Button disabled={running} onClick={() => void run()}>
                <Play /> {running ? '请求中…' : '发送请求'}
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

        <SectionCard title='响应结果'>
          <div className='space-y-4'>
            <div className='flex flex-wrap gap-2'>
              {meta.status !== undefined && (
                <Badge
                  variant={meta.status < 400 ? 'secondary' : 'destructive'}
                >
                  HTTP {meta.status}
                </Badge>
              )}
              {meta.latencyMs && (
                <Badge variant='outline'>耗时 {meta.latencyMs}</Badge>
              )}
              {meta.routedModel && (
                <Badge variant='outline'>路由模型 {meta.routedModel}</Badge>
              )}
              {meta.requestId && (
                <Badge variant='outline' className='font-mono'>
                  {meta.requestId.slice(0, 12)}
                </Badge>
              )}
            </div>
            {error && (
              <Alert variant='destructive'>
                <AlertTitle>请求失败</AlertTitle>
                <AlertDescription className='break-all'>
                  {error}
                </AlertDescription>
              </Alert>
            )}
            {reasoning && (
              <details className='rounded-md border bg-muted/40 p-3'>
                <summary className='cursor-pointer text-xs font-medium text-muted-foreground'>
                  思考过程（Reasoning / Thinking）
                </summary>
                <pre className='mt-2 text-xs whitespace-pre-wrap'>
                  {reasoning}
                </pre>
              </details>
            )}
            <div className='min-h-40 rounded-md border bg-muted/20 p-4 text-sm whitespace-pre-wrap'>
              {output ||
                (running
                  ? '等待首字输出…'
                  : '点击“发送请求”查看多协议网关响应。')}
            </div>
            {rawResponse !== null && (
              <details>
                <summary className='cursor-pointer text-sm'>
                  查看原始协议负载
                </summary>
                <JsonView value={rawResponse} className='mt-2' />
              </details>
            )}
          </div>
        </SectionCard>
      </div>
    </PageLayout>
  )
}
