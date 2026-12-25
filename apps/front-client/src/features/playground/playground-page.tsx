import { useEffect, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { keysApi, marketplaceApi } from '@/api'
import { extractPlaygroundUsage, runPlayground } from '@gateway/ai/playground'
import {
  isConversationalOperation,
  type PlaygroundOperation,
} from '@gateway/ai/values'
import { useRevokeObjectUrl } from '@gateway/console-ui/lib/playground-utils'
import { toast } from 'sonner'
import { describeError } from '@/lib/api-error'
import { useCurrencies } from '@/hooks/use-currencies'
import { useWorkspace } from '@/hooks/use-workspace'
import { PageLayout } from '@/components/page/page-layout'
import {
  invalidatePlaygroundQueries,
  scheduleSettledChargeHydration,
} from './playground-charge-lookup'
import { PlaygroundCompareView } from './playground-compare-view'
import { PlaygroundConversationView } from './playground-conversation-view'
import { type SavedPlaygroundPreset } from './playground-presets-bar'
import {
  PlaygroundMissingKeyAlert,
  PlaygroundPromptCard,
} from './playground-prompt-card'
import {
  PlaygroundHeaderActions,
  PlaygroundToolbar,
} from './playground-toolbar'
import {
  buildAssistantTurn,
  EMPTY_RUN_RESULT,
  playgroundModels,
  validatePlaygroundRun,
  type MessageTurn,
  type RoutingSuffix,
  type RunResult,
  type SingleRunOutcome,
} from './playground-types'
import { estimatePlaygroundUsageCost } from './playground-usage'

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
  const workspace = useWorkspace()
  const { byCode } = useCurrencies()

  const modelsQuery = useQuery({
    queryKey: ['client-models', workspace.currency],
    queryFn: () => marketplaceApi.listModels({ currency: workspace.currency }),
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
  const [pendingUserPrompt, setPendingUserPrompt] = useState<string | null>(
    null
  )
  const [paneA, setPaneA] = useState<RunResult>(EMPTY_RUN_RESULT)
  const [paneB, setPaneB] = useState<RunResult>(EMPTY_RUN_RESULT)

  const abortRef = useRef<AbortController | null>(null)
  const chargeLookupControllersRef = useRef<Set<AbortController>>(new Set())
  const clearGenerationRef = useRef(0)

  useEffect(() => {
    const lookupControllers = chargeLookupControllersRef.current
    return () => {
      clearGenerationRef.current += 1
      abortRef.current?.abort()
      for (const ctrl of lookupControllers) ctrl.abort()
      lookupControllers.clear()
    }
  }, [])

  useRevokeObjectUrl(paneA.audioUrl)
  useRevokeObjectUrl(paneB.audioUrl)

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
    signal: AbortSignal,
    syncHistory: boolean,
    runGeneration: number
  ): Promise<SingleRunOutcome | null> {
    const routedInput = canStream ? `${chosenModel}${suffix}` : chosenModel
    const catalogModel = (modelsQuery.data?.items ?? []).find(
      (item) => item.public_id === chosenModel
    )
    setter({ output: '', reasoning: '', running: true })
    const startedAt = performance.now()
    let requestId: string | undefined
    let routedModel: string | undefined
    let partialText = ''
    let partialReasoning = ''
    let partialTtftMs: number | undefined
    try {
      const result = await runPlayground({
        operation: protocol,
        model: routedInput,
        apiKey: apiKey.trim(),
        systemPrompt,
        history:
          compareMode || !canStream
            ? []
            : history.map(({ role, content }) => ({ role, content })),
        userPrompt,
        maxTokens,
        temperature,
        stream,
        signal,
        captureFrames: true,
        send: (input, abort) =>
          marketplaceApi.invokePlayground(orgId!, input, abort),
        onResponse: (meta) => {
          if (clearGenerationRef.current !== runGeneration) return
          requestId = meta.requestId
          routedModel = meta.routedModel
          setter((previous) => ({ ...previous, ...meta }))
        },
        onProgress: (progress) => {
          if (clearGenerationRef.current !== runGeneration) return
          partialText = progress.text
          partialReasoning = progress.reasoning
          partialTtftMs = progress.ttftMs
          setter((previous) => ({
            ...previous,
            output: progress.text,
            reasoning: progress.reasoning,
            ttftMs: progress.ttftMs,
          }))
        },
      })
      signal.throwIfAborted()
      if (clearGenerationRef.current !== runGeneration) return null
      const usage = extractPlaygroundUsage(protocol, result.raw)
      const estimatedCost = !result.meta.cost
        ? estimatePlaygroundUsageCost(
            catalogModel,
            protocol,
            usage,
            workspace.currency,
            byCode
          )
        : undefined
      const resolvedCost = result.meta.cost ?? estimatedCost
      const costEstimated = !result.meta.cost && Boolean(estimatedCost)
      setter({
        ...result.meta,
        latencyMs: result.elapsedMs,
        output: result.text,
        reasoning: result.reasoning,
        ttftMs: result.ttftMs,
        imageUrls: result.imageUrls,
        audioUrl: result.audio ? URL.createObjectURL(result.audio) : null,
        usage,
        cost: resolvedCost,
        costEstimated,
        running: false,
      })
      if (!result.meta.cost && result.meta.requestId && orgId) {
        scheduleSettledChargeHydration({
          orgId,
          requestId: result.meta.requestId,
          catalog: byCode,
          controllers: chargeLookupControllersRef.current,
          setPane: setter,
          setHistory,
          syncHistory,
        })
      }
      if (result.audio) return null
      return {
        text: result.text,
        reasoning: result.reasoning,
        latencyMs: result.elapsedMs,
        ttftMs: result.ttftMs,
        routedModel: result.meta.routedModel,
        requestId: result.meta.requestId,
        cost: resolvedCost,
        costEstimated,
        usage,
      }
    } catch (err) {
      if (clearGenerationRef.current !== runGeneration) return null
      const elapsedMs = Math.round(performance.now() - startedAt)
      setter((previous) => ({
        ...previous,
        requestId: requestId ?? previous.requestId,
        ...(!signal.aborted
          ? { error: describeError(err).message }
          : { latencyMs: elapsedMs }),
        running: false,
      }))
      if (signal.aborted && (partialText || partialReasoning)) {
        return {
          text: partialText,
          reasoning: partialReasoning,
          latencyMs: elapsedMs,
          ttftMs: partialTtftMs,
          routedModel,
          requestId,
        }
      }
      return null
    }
  }

  const scopeLabel = isPersonal ? '个人账户' : '组织'
  const apiKeyFieldLabel = isPersonal
    ? '个人 API Key（必填）'
    : '组织 API Key（必填）'

  async function handleRun() {
    if (abortRef.current) return
    const validationError = validatePlaygroundRun({
      orgId,
      scopeLabel,
      apiKey,
      targetModel: targetA,
      compareMode: compareMode && canStream,
      targetModelB: targetB,
      userPrompt,
    })
    if (validationError) {
      toast.error(validationError)
      return
    }
    const sentPrompt = userPrompt
    const isSingleConversation = !compareMode && canStream
    const runGeneration = clearGenerationRef.current
    if (isSingleConversation) setPendingUserPrompt(sentPrompt)
    const controller = new AbortController()
    abortRef.current = controller
    const tasks: Promise<SingleRunOutcome | null>[] = [
      runSingle(
        targetA,
        setPaneA,
        controller.signal,
        isSingleConversation,
        runGeneration
      ),
    ]
    if (compareMode && canStream) {
      tasks.push(
        runSingle(targetB, setPaneB, controller.signal, false, runGeneration)
      )
    }
    try {
      const [outcomeA] = await Promise.all(tasks)
      if (
        clearGenerationRef.current === runGeneration &&
        isSingleConversation &&
        outcomeA &&
        (outcomeA.text || outcomeA.reasoning)
      ) {
        setHistory((prev) => [
          ...prev,
          { role: 'user', content: sentPrompt },
          buildAssistantTurn(outcomeA),
        ])
        if (!controller.signal.aborted) setUserPrompt('')
      }
    } finally {
      setPendingUserPrompt(null)
      if (abortRef.current === controller) abortRef.current = null
      invalidatePlaygroundQueries(queryClient)
    }
  }

  function handleClearHistory() {
    clearGenerationRef.current += 1
    abortRef.current?.abort()
    abortRef.current = null
    for (const ctrl of chargeLookupControllersRef.current) ctrl.abort()
    chargeLookupControllersRef.current.clear()
    setHistory([])
    setPendingUserPrompt(null)
    setPaneA(EMPTY_RUN_RESULT)
    setPaneB(EMPTY_RUN_RESULT)
  }

  function handleLoadPreset(preset: SavedPlaygroundPreset) {
    setProtocol(preset.protocol)
    if (preset.model) setModelA(preset.model)
    setSuffix(preset.suffix)
    setMaxTokens(preset.maxTokens)
    setTemperature(preset.temperature)
    setStream(preset.stream)
    setSystemPrompt(preset.systemPrompt)
    if (preset.userPrompt) setUserPrompt(preset.userPrompt)
  }

  const running = paneA.running || paneB.running
  const showSingleConversation = !compareMode && canStream

  return (
    <PageLayout
      title='交互式 Playground'
      description={
        isPersonal
          ? '支持四大对话协议、多模态图像/视频/语音/音乐生成与双模型实时流式对比，通过当前个人空间安全代理直连网关。'
          : '支持四大对话协议、多模态图像/视频/语音/音乐生成与双模型实时流式对比，通过当前组织安全代理直连网关。'
      }
      actions={
        <PlaygroundHeaderActions
          canStream={canStream}
          compareMode={compareMode}
          historyLength={history.length}
          onToggleCompare={() => setCompareMode((prev) => !prev)}
          onClearHistory={handleClearHistory}
        />
      }
    >
      {keysQuery.isSuccess && activeKeyCount === 0 && (
        <PlaygroundMissingKeyAlert scopeLabel={scopeLabel} />
      )}

      <div className='grid grid-cols-1 items-start gap-6 lg:grid-cols-[380px_minmax(0,1fr)]'>
        <PlaygroundToolbar
          orgId={orgId}
          isPersonal={isPersonal}
          canManagePresets={canManagePresets}
          apiKeyFieldLabel={apiKeyFieldLabel}
          apiKey={apiKey}
          protocol={protocol}
          canStream={canStream}
          compareMode={compareMode}
          modelOptions={modelOptions}
          modelA={modelA}
          modelB={modelB}
          defaultA={defaultA}
          defaultB={defaultB}
          targetA={targetA}
          suffix={suffix}
          maxTokens={maxTokens}
          temperature={temperature}
          stream={stream}
          systemPrompt={systemPrompt}
          userPrompt={userPrompt}
          onApiKeyChange={setApiKey}
          onProtocolChange={setProtocol}
          onModelAChange={setModelA}
          onModelBChange={setModelB}
          onSuffixChange={setSuffix}
          onMaxTokensChange={setMaxTokens}
          onTemperatureChange={setTemperature}
          onStreamChange={setStream}
          onSystemPromptChange={setSystemPrompt}
          onLoadPreset={handleLoadPreset}
        />

        <div className='min-w-0 space-y-4'>
          <PlaygroundPromptCard
            userPrompt={userPrompt}
            running={running}
            onUserPromptChange={setUserPrompt}
            onRun={() => void handleRun()}
            onStop={() => abortRef.current?.abort()}
          />

          {showSingleConversation ? (
            <PlaygroundConversationView
              history={history}
              pane={paneA}
              pendingUserPrompt={pendingUserPrompt}
            />
          ) : (
            <PlaygroundCompareView
              compareMode={compareMode}
              canStream={canStream}
              targetA={targetA}
              targetB={targetB}
              paneA={paneA}
              paneB={paneB}
            />
          )}
        </div>
      </div>
    </PageLayout>
  )
}
