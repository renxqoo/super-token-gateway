import { SectionCard } from '@gateway/console-ui/page/section-card'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { TurnMetricsBadges } from './playground-metrics-badges'
import { type RunResult } from './playground-types'

export function PlaygroundCompareView({
  compareMode,
  canStream,
  targetA,
  targetB,
  paneA,
  paneB,
}: {
  compareMode: boolean
  canStream: boolean
  targetA: string
  targetB: string
  paneA: RunResult
  paneB: RunResult
}) {
  const isComparing = compareMode && canStream
  const panes = [
    {
      title: isComparing ? `模型 A：${targetA || '未选择'}` : '模型响应',
      result: paneA,
    },
    ...(isComparing
      ? [
          {
            title: `模型 B：${targetB || '未选择'}`,
            result: paneB,
          },
        ]
      : []),
  ]

  return (
    <div
      className={
        isComparing
          ? 'grid grid-cols-1 gap-4 md:grid-cols-2'
          : 'grid grid-cols-1 gap-4'
      }
    >
      {panes.map(({ title, result }) => (
        <SectionCard
          key={title}
          title={title}
          className='min-w-0 wrap-anywhere'
        >
          <div className='space-y-3'>
            <TurnMetricsBadges
              ttftMs={result.ttftMs}
              latencyMs={result.latencyMs}
              routedModel={result.routedModel}
              usage={result.usage}
              cost={result.cost}
              costEstimated={result.costEstimated}
              requestId={result.requestId}
            />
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
  )
}
