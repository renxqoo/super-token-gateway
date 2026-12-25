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
  splitModelSuffix,
  useRevokeObjectUrl,
  type OptionalRoutingSuffix,
  type RoutingSuffix,
} from '@gateway/console-ui/lib/playground-utils'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  publicApiKeyHeaders,
  publicInferenceDisplayPath,
  publicInferencePath,
} from '@gateway/contracts/public-inference'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { resolveGatewayCurlOrigin } from '@/lib/quickstart'
import { PageLayout } from '@/components/page/page-layout'
import { PlaygroundRequestPanel } from './playground-request-panel'
import {
  PlaygroundResponsePanel,
  type PlaygroundResponseMeta,
} from './playground-response-panel'

export function AdminPlaygroundPage() {
  const modelsQuery = useQuery({
    queryKey: ['admin-models'],
    queryFn: () => catalogApi.listModels(),
  })
  const modelOptions = modelsQuery.data?.items ?? []

  const [protocol, setProtocol] = useState<PlaygroundOperation>('chat')
  const [selectedCatalogModel, setSelectedCatalogModel] = useState('')
  const [routingSuffix, setRoutingSuffix] = useState<OptionalRoutingSuffix>('')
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
  const [meta, setMeta] = useState<PlaygroundResponseMeta>({})
  const [error, setError] = useState<string | null>(null)
  const abortRef = useRef<AbortController | null>(null)

  useEffect(() => () => abortRef.current?.abort(), [])
  useRevokeObjectUrl(audioUrl)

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

  async function copyCurl() {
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
    try {
      await navigator.clipboard.writeText(curl)
      toast.success('cURL 命令已复制（已自动脱敏密钥）')
    } catch {
      toast.error('复制 cURL 失败，请检查浏览器剪贴板权限')
    }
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
        <PlaygroundRequestPanel
          protocol={protocol}
          canStream={canStream}
          modelOptions={modelOptions}
          hasCatalogModels={hasCatalogModels}
          useCustomInput={useCustomInput}
          customModelMode={customModelMode}
          customModelInput={customModelInput}
          resolvedCatalogBase={resolvedCatalogBase}
          routingSuffix={routingSuffix}
          activeSuffix={activeSuffix}
          effectiveModel={effectiveModel}
          apiKey={apiKey}
          showKey={showKey}
          maxTokens={maxTokens}
          temperature={temperature}
          stream={stream}
          systemPrompt={systemPrompt}
          userPrompt={userPrompt}
          running={running}
          onToggleCustomMode={handleToggleCustomMode}
          onSuffixClick={handleSuffixClick}
          onCustomModelInputChange={setCustomModelInput}
          onSelectCatalogModel={setSelectedCatalogModel}
          onApiKeyChange={setApiKey}
          onToggleShowKey={() => setShowKey((prev) => !prev)}
          onMaxTokensChange={setMaxTokens}
          onTemperatureChange={setTemperature}
          onStreamChange={setStream}
          onSystemPromptChange={setSystemPrompt}
          onUserPromptChange={setUserPrompt}
          onRun={() => void run()}
          onCopyCurl={() => void copyCurl()}
          onStop={() => abortRef.current?.abort()}
        />

        <PlaygroundResponsePanel
          meta={meta}
          error={error}
          reasoning={reasoning}
          imageUrls={imageUrls}
          audioUrl={audioUrl}
          output={output}
          running={running}
          rawResponse={rawResponse}
          rawExpanded={rawExpanded}
          onToggleRawExpanded={() => setRawExpanded((prev) => !prev)}
        />
      </section>
    </PageLayout>
  )
}
