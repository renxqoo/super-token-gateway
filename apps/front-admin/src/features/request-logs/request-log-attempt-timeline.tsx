import { cn } from '@gateway/console-ui/lib/utils'
import { type RequestLogAttempt } from '@/api/observability'
import { ProviderBadge } from '@/components/display/provider-badge'

type WaterfallStep = {
  attempt: RequestLogAttempt
  index: number
  startMs: number
  endMs: number
  offsetPct: number
  widthPct: number
  ttftPct: number
  streamPct: number
}

function buildWaterfallSteps(
  attempts: readonly RequestLogAttempt[],
  totalDurationMs: number
): WaterfallStep[] {
  const sumLatency = attempts.reduce(
    (sum, item) => sum + Math.max(0, item.latency_ms),
    0
  )
  const scaleMs = Math.max(totalDurationMs, sumLatency, 1)
  let cursorMs = 0

  return attempts.map((attempt, index) => {
    const startMs = cursorMs
    const duration = Math.max(0, attempt.latency_ms)
    const endMs = startMs + duration
    cursorMs = endMs

    const offsetPct = Math.min(96, (startMs / scaleMs) * 100)
    const widthPct = Math.max(
      4,
      Math.min(100 - offsetPct, (duration / scaleMs) * 100)
    )
    const hasValidTtft =
      attempt.status < 400 &&
      attempt.ttft_ms !== null &&
      attempt.ttft_ms !== undefined &&
      attempt.ttft_ms > 0 &&
      duration > 0
    const ttftRatio = hasValidTtft
      ? Math.min(1, (attempt.ttft_ms ?? 0) / duration)
      : 0

    return {
      attempt,
      index,
      startMs,
      endMs,
      offsetPct,
      widthPct,
      ttftPct: widthPct * ttftRatio,
      streamPct: widthPct * (1 - ttftRatio),
    }
  })
}

export function RequestLogAttemptTimeline({
  attempts,
  totalDurationMs,
}: {
  attempts: readonly RequestLogAttempt[]
  totalDurationMs: number
}) {
  const waterfall = buildWaterfallSteps(attempts, totalDurationMs)

  return (
    <section className='space-y-3'>
      <div className='flex items-center justify-between'>
        <h3 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
          上游尝试与故障转移链 · {attempts.length} 次
        </h3>
        <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
          总耗时 {totalDurationMs.toLocaleString()}ms
        </span>
      </div>

      {waterfall.length === 0 ? (
        <div className='token-well px-4 py-3 text-[12.5px] text-[var(--text-muted)]'>
          无上游路由尝试记录。
        </div>
      ) : (
        <div className='space-y-2.5'>
          {waterfall.map((step) => {
            const isError = step.attempt.status >= 400
            const isFailover = isError && step.index < waterfall.length - 1
            const streamMs =
              step.attempt.ttft_ms !== null &&
              step.attempt.ttft_ms !== undefined
                ? Math.max(0, step.attempt.latency_ms - step.attempt.ttft_ms)
                : null
            return (
              <div
                key={`${step.attempt.channel_id}-${step.attempt.upstream_model}-${step.index}`}
                className={cn(
                  'rounded-xl border p-3.5',
                  isError
                    ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]'
                    : 'border-[var(--status-success-border)] bg-[var(--status-success-bg)]'
                )}
              >
                <div className='flex items-center justify-between gap-2'>
                  <div className='flex min-w-0 items-center gap-2'>
                    <span
                      className={cn(
                        'font-mono-tabular shrink-0 rounded border bg-[var(--bg-surface)] px-1.5 py-0.5 text-[11.5px] font-bold',
                        isError
                          ? 'border-[var(--status-danger-border)] text-[var(--status-danger)]'
                          : 'border-[var(--status-success-border)] text-[var(--status-success)]'
                      )}
                    >
                      #{step.index + 1}
                    </span>
                    <ProviderBadge provider={step.attempt.upstream_model} />
                    <span className='font-mono-tabular truncate text-[12.5px] font-semibold text-[var(--text-primary)]'>
                      {step.attempt.upstream_model}
                    </span>
                    {step.attempt.channel_key_hint && (
                      <span className='font-mono-tabular shrink-0 text-[11.5px] text-[var(--text-secondary)]'>
                        · {step.attempt.channel_key_hint}
                      </span>
                    )}
                  </div>
                  <div className='flex shrink-0 items-center gap-2'>
                    <span
                      className={cn(
                        'font-mono-tabular rounded-full border bg-[var(--bg-surface)] px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                        isError
                          ? 'border-[var(--status-danger-border)] text-[var(--status-danger)]'
                          : 'border-[var(--status-success-border)] text-[var(--status-success)]'
                      )}
                    >
                      HTTP {step.attempt.status}
                    </span>
                    <span
                      className={cn(
                        'font-mono-tabular text-[12px] font-semibold whitespace-nowrap',
                        isError
                          ? 'text-[var(--status-danger)]'
                          : 'text-[var(--status-success)]'
                      )}
                    >
                      {step.attempt.latency_ms.toLocaleString()}ms
                    </span>
                  </div>
                </div>

                <div className='mt-2.5 flex h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface)]/80'>
                  {step.offsetPct > 0 && (
                    <div
                      className='h-full shrink-0'
                      style={{ width: `${step.offsetPct}%` }}
                    />
                  )}
                  {isError ? (
                    <div
                      className='h-full rounded-full'
                      style={{
                        width: `${step.widthPct}%`,
                        backgroundColor: 'var(--status-danger)',
                      }}
                    />
                  ) : step.ttftPct > 0 ? (
                    <>
                      <div
                        className='h-full rounded-l-full bg-emerald-400'
                        style={{ width: `${step.ttftPct}%` }}
                        title={`TTFT ${step.attempt.ttft_ms}ms`}
                      />
                      <div
                        className='h-full rounded-r-full'
                        style={{
                          width: `${step.streamPct}%`,
                          backgroundColor: 'var(--status-success)',
                        }}
                        title={`Stream ${streamMs ?? 0}ms`}
                      />
                    </>
                  ) : (
                    <div
                      className='h-full rounded-full'
                      style={{
                        width: `${step.widthPct}%`,
                        backgroundColor: 'var(--status-success)',
                      }}
                    />
                  )}
                </div>

                <div className='mt-2 flex flex-wrap items-center justify-between gap-2 text-[12px]'>
                  <span
                    className={cn(
                      'font-mono-tabular font-medium',
                      isError
                        ? 'text-[var(--status-danger)]'
                        : 'text-[var(--status-success)]'
                    )}
                  >
                    {isError
                      ? `${step.attempt.error_code ?? step.attempt.retry_kind ?? 'upstream_error'}${isFailover ? ' · 自动切流' : ''}`
                      : `命中成功${step.attempt.ttft_ms != null ? ` · TTFT ${step.attempt.ttft_ms}ms + Stream ${streamMs ?? 0}ms` : ''}`}
                  </span>
                  <span className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
                    {step.startMs}ms → {step.endMs}ms
                  </span>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </section>
  )
}
