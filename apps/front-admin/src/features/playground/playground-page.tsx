import { useEffect, useRef, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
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
import { Copy, Eye, EyeOff, Play, Square } from 'lucide-react'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { resolveGatewayCurlOrigin } from '@/lib/quickstart'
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
import { SectionCard } from '@/components/page/section-card'

export function AdminPlaygroundPage() {
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const modelOptions = modelsQuery.data?.items ?? []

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
    const chosenModel =
      model.trim() || modelOptions[0]?.public_id || 'your-model'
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
    const chosenModel = model.trim() || modelOptions[0]?.public_id || ''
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

  return (
    <PageLayout
      title='协议调试台'
      description='选择接口和模型，验证当前路由的实际响应或生成脱敏 cURL 命令。'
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
                  placeholder='选择模型或填写模型 ID'
                  onChange={(event) => setModel(event.target.value)}
                />
                <Select
                  value={
                    modelOptions.some((o) => o.public_id === model) ? model : ''
                  }
                  onValueChange={(next) => {
                    if (next) setModel(next)
                  }}
                >
                  <SelectTrigger aria-label='从模型目录快速选择'>
                    <SelectValue placeholder='从目录选择模型' />
                  </SelectTrigger>
                  <SelectContent>
                    {modelOptions.map((item) => (
                      <SelectItem key={item.id} value={item.public_id}>
                        {item.public_id}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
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
                        modelOptions[0]?.public_id ||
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
                  autoComplete='new-password'
                  spellCheck={false}
                  value={apiKey}
                  placeholder='sk_live_...'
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
                <CopyableText value={meta.requestId} className='max-w-none' />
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
