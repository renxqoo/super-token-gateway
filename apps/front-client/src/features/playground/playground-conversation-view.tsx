import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { TurnMetricsBadges } from './playground-metrics-badges'
import { type MessageTurn, type RunResult } from './playground-types'

export function PlaygroundConversationView({
  history,
  pane,
  pendingUserPrompt,
}: {
  history: readonly MessageTurn[]
  pane: RunResult
  pendingUserPrompt: string | null
}) {
  return (
    <SectionCard
      title={
        history.length > 0 ? `对话记录（${history.length / 2} 轮）` : '模型响应'
      }
      className='min-w-0 wrap-anywhere'
    >
      <div className='space-y-3'>
        <TurnMetricsBadges
          ttftMs={pane.ttftMs}
          latencyMs={pane.latencyMs}
          routedModel={pane.routedModel}
          usage={pane.usage}
          cost={pane.cost}
          costEstimated={pane.costEstimated}
          requestId={pane.requestId}
        />
        {pane.error && (
          <Alert variant='destructive'>
            <AlertTitle>调用失败</AlertTitle>
            <AlertDescription className='break-all'>
              {pane.error}
            </AlertDescription>
          </Alert>
        )}
        {history.length === 0 &&
        !pane.running &&
        !pane.output &&
        !pane.reasoning ? (
          <div className='min-h-40 rounded-md border bg-muted/20 p-4 text-sm text-muted-foreground'>
            填写 API Key 并发送提示词以查看实时输出。
          </div>
        ) : (
          <div
            data-testid='playground-conversation'
            className='max-h-[560px] space-y-3 overflow-y-auto pr-1'
          >
            {history.map((turn, idx) => (
              <div
                key={idx}
                data-testid={`playground-turn-${turn.role}-${idx}`}
                className={
                  turn.role === 'user'
                    ? 'rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)]/50 p-3.5 text-sm'
                    : 'space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-sm'
                }
              >
                <div className='mb-1.5 flex flex-wrap items-center justify-between gap-2'>
                  <Badge
                    variant={turn.role === 'user' ? 'brand' : 'secondary'}
                    className='text-[10px]'
                  >
                    {turn.role === 'user' ? '用户' : '助手'}
                  </Badge>
                  {turn.role === 'assistant' && (
                    <TurnMetricsBadges
                      ttftMs={turn.ttftMs}
                      latencyMs={turn.latencyMs}
                      routedModel={turn.routedModel}
                      usage={turn.usage}
                      cost={turn.cost}
                      costEstimated={turn.costEstimated}
                      requestId={turn.requestId}
                    />
                  )}
                </div>
                {turn.reasoning && (
                  <details
                    open={!turn.content}
                    className='rounded-md border bg-muted/40 p-2.5'
                  >
                    <summary className='cursor-pointer text-xs font-medium text-muted-foreground'>
                      思考过程（Reasoning / Thinking）
                    </summary>
                    <pre className='mt-2 text-xs whitespace-pre-wrap'>
                      {turn.reasoning}
                    </pre>
                  </details>
                )}
                {turn.content && (
                  <div className='whitespace-pre-wrap'>{turn.content}</div>
                )}
              </div>
            ))}
            {pane.running && (
              <>
                {pendingUserPrompt && (
                  <div className='rounded-lg border border-[var(--brand-border)] bg-[var(--brand-soft)]/50 p-3.5 text-sm'>
                    <div className='mb-1.5'>
                      <Badge variant='brand' className='text-[10px]'>
                        用户
                      </Badge>
                    </div>
                    <div className='whitespace-pre-wrap'>
                      {pendingUserPrompt}
                    </div>
                  </div>
                )}
                <div
                  data-testid='playground-streaming-turn'
                  className='space-y-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-3.5 text-sm'
                >
                  <div className='flex items-center gap-2'>
                    <Badge variant='secondary' className='text-[10px]'>
                      助手（生成中…）
                    </Badge>
                  </div>
                  {pane.reasoning && (
                    <details
                      open
                      className='rounded-md border bg-muted/40 p-2.5'
                    >
                      <summary className='cursor-pointer text-xs font-medium text-muted-foreground'>
                        思考过程（Reasoning / Thinking）
                      </summary>
                      <pre className='mt-2 text-xs whitespace-pre-wrap'>
                        {pane.reasoning}
                      </pre>
                    </details>
                  )}
                  <div className='whitespace-pre-wrap'>
                    {pane.output || '等待流式输出…'}
                  </div>
                </div>
              </>
            )}
          </div>
        )}
      </div>
    </SectionCard>
  )
}
