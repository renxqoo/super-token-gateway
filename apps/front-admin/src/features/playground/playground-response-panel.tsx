import { Link } from '@tanstack/react-router'
import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  Alert,
  AlertDescription,
  AlertTitle,
} from '@gateway/console-ui/ui/alert'
import { Badge } from '@gateway/console-ui/ui/badge'
import { ArrowUpRight, ChevronDown, ChevronUp, Sparkles } from 'lucide-react'

export type PlaygroundResponseMeta = {
  status?: number
  latencyMs?: string
  requestId?: string
  routedModel?: string
  cost?: string
}

export function PlaygroundResponsePanel({
  meta,
  error,
  reasoning,
  imageUrls,
  audioUrl,
  output,
  running,
  rawResponse,
  rawExpanded,
  onToggleRawExpanded,
}: {
  meta: PlaygroundResponseMeta
  error: string | null
  reasoning: string
  imageUrls: readonly string[]
  audioUrl: string | null
  output: string
  running: boolean
  rawResponse: unknown
  rawExpanded: boolean
  onToggleRawExpanded: () => void
}) {
  return (
    <div className='token-card col-span-12 flex flex-col gap-4 p-5 xl:col-span-7'>
      <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-3 py-2'>
        <div className='flex flex-wrap items-center gap-1.5'>
          {meta.status !== undefined ? (
            <Badge
              variant={meta.status < 400 ? 'success' : 'destructive'}
              className='font-mono-tabular'
            >
              HTTP {meta.status}
            </Badge>
          ) : (
            <Badge variant='outline'>待发送</Badge>
          )}
          {meta.latencyMs && (
            <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--text-primary)]'>
              耗时 {meta.latencyMs}
            </span>
          )}
          {meta.routedModel && (
            <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-medium text-[var(--status-info)]'>
              路由模型 {meta.routedModel}
            </span>
          )}
          {meta.cost && (
            <span className='font-mono-tabular inline-flex items-center rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-semibold text-[var(--brand-text)]'>
              费用 {meta.cost}
            </span>
          )}
        </div>
        {meta.requestId && (
          <div className='flex shrink-0 items-center gap-1.5'>
            <CopyableText
              value={meta.requestId}
              className='max-w-none rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px]'
            />
            <Link
              to='/request-logs'
              search={{ request_id: meta.requestId } as never}
              className='btn-nowrap hover-brand-soft inline-flex items-center gap-0.5 rounded-md border border-[var(--brand-border)] bg-[var(--brand-soft)] px-2 py-1 text-[11.5px] font-semibold text-[var(--brand-on-soft)] transition-colors'
            >
              <span>计费轨迹</span>
              <ArrowUpRight className='size-3' />
            </Link>
          </div>
        )}
      </div>

      {error && (
        <Alert variant='destructive'>
          <AlertTitle>请求失败</AlertTitle>
          <AlertDescription className='break-all'>{error}</AlertDescription>
        </Alert>
      )}

      {reasoning && (
        <details
          open
          className='rounded-xl border border-[var(--brand-border)] bg-[var(--brand-soft)]/70 p-3.5'
        >
          <summary className='flex cursor-pointer items-center gap-1.5 text-[12px] font-semibold text-[var(--brand-on-soft)]'>
            <Sparkles className='size-3.5 text-[var(--brand-text)]' />
            思考过程（Reasoning / Thinking）
          </summary>
          <pre className='mt-2 text-[12px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]'>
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
              className='w-full rounded-xl border border-[var(--border-subtle)] object-cover'
            />
          ))}
        </div>
      )}

      {audioUrl && (
        <audio controls src={audioUrl} className='w-full'>
          您的浏览器不支持音频播放。
        </audio>
      )}

      <div className='min-h-[220px] flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)]/50 p-4 text-[13.5px] leading-relaxed whitespace-pre-wrap text-[var(--text-primary)]'>
        {output || (
          <div className='flex h-full min-h-[180px] flex-col items-center justify-center gap-1.5 text-center'>
            <span className='text-[13px] font-medium text-[var(--text-secondary)]'>
              {running ? '正在等待上游流式响应…' : '等待调试请求输出'}
            </span>
            <span className='text-[12px] text-[var(--text-muted)]'>
              点击左侧「发送请求」验证统一协议响应、思考过程与计费明细
            </span>
          </div>
        )}
      </div>

      <div className='mt-auto overflow-hidden rounded-xl border border-[#1f2937] bg-[var(--bg-code)]'>
        <div className='flex items-center justify-between border-b border-[#1f2937] px-4 py-2.5'>
          <div className='font-mono-tabular flex items-center gap-2 text-[12px] font-medium text-gray-300'>
            <span
              className={cn(
                'size-2 rounded-full',
                rawResponse !== null ? 'bg-emerald-400' : 'bg-gray-500'
              )}
            />
            <span>原始协议负载 (SSE / JSON)</span>
          </div>
          <button
            type='button'
            aria-expanded={rawExpanded}
            onClick={onToggleRawExpanded}
            className='inline-flex items-center gap-1 text-[11.5px] text-gray-300 transition-colors hover:text-white'
          >
            <span>{rawExpanded ? '收起' : '展开'}</span>
            {rawExpanded ? (
              <ChevronUp className='size-3.5' />
            ) : (
              <ChevronDown className='size-3.5' />
            )}
          </button>
        </div>
        {rawExpanded &&
          (rawResponse !== null ? (
            <JsonView
              title='SSE / JSON Frame'
              value={rawResponse}
              className='rounded-none border-0'
            />
          ) : (
            <div className='font-mono-tabular px-4 py-3.5 text-[11.5px] leading-[19px] text-gray-400'>
              发送请求后将在此捕获原始 SSE 分帧或完整协议 JSON 负载。
            </div>
          ))}
      </div>
    </div>
  )
}
