import { useEffect, useState } from 'react'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import { RefreshCw } from 'lucide-react'
import { computeRefreshCountdownSec } from './channel-health-format'

const REFRESH_OPTIONS: { value: number | false; label: string }[] = [
  { value: 10_000, label: '10s' },
  { value: 30_000, label: '30s' },
  { value: false, label: '手动' },
]

export function ChannelHealthRefreshControls({
  refreshMs,
  lastRefreshedAt,
  isFetching,
  onRefreshMsChange,
  onRefresh,
}: {
  refreshMs: number | false
  lastRefreshedAt: number
  isFetching: boolean
  onRefreshMsChange: (value: number | false) => void
  onRefresh: () => void
}) {
  const [nowMs, setNowMs] = useState(() => Date.now())

  useEffect(() => {
    if (refreshMs === false || lastRefreshedAt <= 0) return
    const timer = window.setInterval(() => {
      setNowMs(Date.now())
    }, 1_000)
    return () => window.clearInterval(timer)
  }, [refreshMs, lastRefreshedAt])

  const countdownSec = computeRefreshCountdownSec(
    lastRefreshedAt,
    refreshMs,
    Math.max(nowMs, lastRefreshedAt)
  )
  const refreshButtonLabel = isFetching
    ? '刷新中…'
    : countdownSec !== null
      ? `刷新 ${countdownSec}s`
      : '立即刷新'

  return (
    <div className='flex flex-wrap items-center gap-2.5'>
      <div
        className='inline-flex h-9 items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
        role='group'
        aria-label='自动刷新频率'
      >
        {REFRESH_OPTIONS.map((opt) => (
          <button
            key={String(opt.value)}
            type='button'
            aria-pressed={refreshMs === opt.value}
            onClick={() => {
              onRefreshMsChange(opt.value)
              setNowMs(Date.now())
            }}
            className={cn(
              'font-mono-tabular h-full rounded-md px-2.5 text-[12px] transition-colors',
              refreshMs === opt.value
                ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-2xs'
                : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
            )}
          >
            {opt.label}
          </button>
        ))}
      </div>
      <Button
        variant='outline'
        size='default'
        className='font-mono-tabular min-w-[96px] text-[12.5px]'
        disabled={isFetching}
        onClick={() => {
          setNowMs(Date.now())
          onRefresh()
        }}
      >
        <RefreshCw
          className={cn(
            'size-3.5 text-[var(--brand-text)]',
            isFetching && 'animate-spin'
          )}
        />
        {refreshButtonLabel}
      </Button>
    </div>
  )
}
