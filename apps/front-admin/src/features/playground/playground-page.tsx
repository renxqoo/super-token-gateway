import { useEffect, useRef, useState } from 'react'
import { Link } from '@tanstack/react-router'
import { parityApi } from '@/api'
import { playgroundLabels, runPlayground } from '@gateway/ai/playground'
import {
  isConversationalOperation,
  playgroundOperations,
  type PlaygroundOperation,
} from '@gateway/ai/values'
import { publicInferenceDisplayPath } from '@gateway/contracts/public-inference'
import { Copy, Eye, EyeOff, Play, Square } from 'lucide-react'
import { toast } from 'sonner'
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
import { CopyableText } from '@/components/display/copyable-text'
import { JsonView } from '@/components/display/json-view'
import { SearchSelect } from '@/components/form/search-select'
import { PageLayout } from '@/components/page/page-layout'
import { SectionCard } from '@/components/page/section-card'
import { useModels } from '@/features/shared/entity-options'

export function AdminPlaygroundPage() {
  const models = useModels()
  const [protocol, setProtocol] = useState<PlaygroundOperation>('chat')
  const [model, setModel] = useState('')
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

  const canStream = isConversationalOperation(protocol)

  function copyCurl() {
    const chosenModel = model.trim() || models.options[0]?.value || 'gpt-4o'
    const path = publicInferenceDisplayPath(protocol)
    const payload = canStream
      ? {
          model: chosenModel,
          stream,
          messages: [
            ...(systemPrompt.trim()
              ? [{ role: 'system', content: systemPrompt }]
              : []),
            { role: 'user', content: userPrompt },
          ],
        }
      : { model: chosenModel, input: userPrompt }
    const curl = [
      `curl -X POST "${window.location.origin}${path}"`,
      `  -H "Authorization: Bearer ${apiKey.trim() ? 'YOUR_API_KEY' : 'sk_...'}"`,
      `  -H "Content-Type: application/json"`,
      `  -d '${JSON.stringify(payload).replaceAll("'", "'\\''")}'`,
    ].join(' \\\n')
    void navigator.clipboard.writeText(curl)
    toast.success('cURL 命令已复制（已自动脱敏密钥）')
  }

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
        send: parityApi.runPlayground,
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

  return (
    <PageLayout
      title='协议调试台'
      description='直接通过 OpenAI Chat / Responses、Anthropic Messages、Google Gemini 与多模态接口测试任意路由模型。'
    >
      <div className='grid items-start gap-6 xl:grid-cols-2'>
        <SectionCard title='请求配置'>
          <div className='grid gap-4'>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-protocol'>入口协议</Label>
              <Select
                value={protocol}
                onValueChange={(value) =>
                  setProtocol(value as PlaygroundOperation)
                }
              >
                <SelectTrigger id='pg-protocol'>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {playgroundOperations.map((operation) => (
                    <SelectItem key={operation} value={operation}>
                      {`${playgroundLabels[operation]} (${publicInferenceDisplayPath(operation)})`}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-model'>
                模型名称（支持 :floor / :nitro / :thinking）
              </Label>
              <div className='grid gap-2 sm:grid-cols-[minmax(0,1fr)_14rem]'>
                <Input
                  id='pg-model'
                  value={model}
                  placeholder={models.options[0]?.value ?? '例如 gpt-4o'}
                  onChange={(event) => setModel(event.target.value)}
                />
                <SearchSelect
                  aria-label='从模型目录快速选择'
                  value={
                    models.options.some((o) => o.value === model) ? model : ''
                  }
                  onValueChange={(next) => {
                    if (next) setModel(next)
                  }}
                  options={models.options}
                  loading={models.loading}
                  emptyLabel='从目录选择模型'
                />
              </div>
              <div className='flex flex-wrap gap-1.5'>
                {[':floor', ':nitro', ':thinking'].map((suffix) => (
                  <Button
                    key={suffix}
                    type='button'
                    size='sm'
                    variant='outline'
                    className='h-6 px-2 font-mono text-[11px]'
                    onClick={() => {
                      const base = (
                        model.trim() ||
                        models.options[0]?.value ||
                        ''
                      ).replace(/:(floor|nitro|thinking)$/, '')
                      if (base) setModel(`${base}${suffix}`)
                    }}
                  >
                    {suffix}
                  </Button>
                ))}
              </div>
            </div>
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-apikey'>推理 API Key</Label>
              <div className='flex gap-2'>
                <Input
                  id='pg-apikey'
                  type={showKey ? 'text' : 'password'}
                  value={apiKey}
                  placeholder='sk_...'
                  onChange={(event) => setApiKey(event.target.value)}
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
              <>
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
              </>
            )}
            {(canStream || protocol === 'rerank') && (
              <div className='grid gap-1.5'>
                <Label htmlFor='pg-system'>
                  {protocol === 'rerank'
                    ? '候选文档（每行一条）'
                    : '系统提示词'}
                </Label>
                <Textarea
                  id='pg-system'
                  rows={2}
                  value={systemPrompt}
                  onChange={(event) => setSystemPrompt(event.target.value)}
                />
              </div>
            )}
            <div className='grid gap-1.5'>
              <Label htmlFor='pg-user'>
                {canStream ? '用户输入' : '提示词 / 输入内容'}
              </Label>
              <Textarea
                id='pg-user'
                rows={4}
                value={userPrompt}
                onChange={(event) => setUserPrompt(event.target.value)}
              />
            </div>
            <div className='flex flex-wrap gap-2'>
              <Button disabled={running} onClick={() => void run()}>
                <Play /> {running ? '请求中…' : '发送请求'}
              </Button>
              <Button type='button' variant='outline' onClick={copyCurl}>
                <Copy /> 复制 cURL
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
              {meta.cost && <Badge variant='outline'>费用 {meta.cost}</Badge>}
              {meta.requestId && (
                <>
                  <CopyableText value={meta.requestId} className='max-w-none' />
                  <Button asChild size='sm' variant='link'>
                    <Link
                      to='/ops/requests'
                      search={{ request_id: meta.requestId } as never}
                    >
                      本次请求日志
                    </Link>
                  </Button>
                  <Button asChild size='sm' variant='link'>
                    <Link
                      to='/requests/$requestId'
                      params={{ requestId: meta.requestId }}
                    >
                      本次请求账务
                    </Link>
                  </Button>
                </>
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
            {imageUrls.length > 0 && (
              <div className='grid gap-3 sm:grid-cols-2'>
                {imageUrls.map((url, idx) => (
                  <img
                    key={idx}
                    src={url}
                    alt={`生成图像 ${idx + 1}`}
                    className='w-full rounded-md border object-cover'
                  />
                ))}
              </div>
            )}
            {audioUrl && (
              <audio controls src={audioUrl} className='w-full'>
                您的浏览器不支持音频播放。
              </audio>
            )}
            <div className='min-h-40 rounded-md border bg-muted/20 p-4 text-sm whitespace-pre-wrap'>
              {output ||
                (running
                  ? '等待响应输出…'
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
