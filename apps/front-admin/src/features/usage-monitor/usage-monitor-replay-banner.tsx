import { useMemo } from 'react'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  type AdminUsageMonitorFinding,
  type UsageMonitorReplayResult,
} from '@/api/observability'

type UsageMonitorReplayBannerProps = {
  lastReplay: UsageMonitorReplayResult['summary'] | null
  items?: readonly AdminUsageMonitorFinding[]
  total?: number
}

export function UsageMonitorReplayBanner({
  lastReplay,
  items,
  total,
}: UsageMonitorReplayBannerProps) {
  const liveSummary = useMemo(() => {
    if (!items) return null
    let open = 0
    let spendSpike = 0
    let errorBurst = 0
    let highReject = 0
    let keyAbuse = 0
    let ipBlockBurst = 0
    for (const item of items) {
      if (item.status === 'OPEN') open += 1
      if (item.rule_code === 'SPEND_SPIKE') spendSpike += 1
      if (item.rule_code === 'ERROR_BURST') errorBurst += 1
      if (item.rule_code === 'HIGH_REJECT_RATE') highReject += 1
      if (item.rule_code === 'KEY_ABUSE') keyAbuse += 1
      if (item.rule_code === 'IP_BLOCK_BURST') ipBlockBurst += 1
    }
    const pageCount = items.length
    const effectiveTotal = total ?? pageCount
    const isPageScoped = total !== undefined && total > pageCount
    return {
      total: effectiveTotal,
      pageCount,
      isPageScoped,
      open,
      spendSpike,
      errorBurst,
      highReject,
      keyAbuse,
      ipBlockBurst,
    }
  }, [items, total])

  if (lastReplay) {
    return (
      <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12.5px]'>
        <div className='flex items-center gap-2.5'>
          <span
            aria-hidden='true'
            className='size-2 shrink-0 rounded-full bg-[var(--brand-primary)]'
          />
          <span className='font-medium text-[var(--text-primary)]'>
            最近检测{' '}
            <span className='font-mono-tabular'>
              {formatDateTime(lastReplay.window_start)}–
              {formatDateTime(lastReplay.window_end)}
            </span>
            {lastReplay.windows_evaluated !== undefined && (
              <>
                {' '}
                · 扫描{' '}
                <span className='font-mono-tabular font-semibold'>
                  {lastReplay.windows_evaluated}
                </span>{' '}
                个活跃窗口
              </>
            )}{' '}
            · 新增发现{' '}
            <span className='font-mono-tabular font-semibold'>
              {lastReplay.findings_created}
            </span>{' '}
            条（费用突增{' '}
            <span className='font-mono-tabular font-semibold'>
              {lastReplay.spend_spike_findings}
            </span>{' '}
            · 高频报错{' '}
            <span className='font-mono-tabular font-semibold'>
              {lastReplay.error_burst_findings}
            </span>{' '}
            · 高拒绝率{' '}
            <span className='font-mono-tabular'>
              {lastReplay.high_reject_rate_findings}
            </span>
            {(lastReplay.ip_block_burst_findings ?? 0) > 0
              ? ` · IP 白名单拦截突增 ${lastReplay.ip_block_burst_findings}`
              : ''}
            ）
          </span>
        </div>
        <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
          手动巡检完成
        </span>
      </div>
    )
  }

  if (!liveSummary) return null

  return (
    <div className='flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-4 py-2.5 text-[12.5px]'>
      <div className='flex items-center gap-2.5'>
        <span
          aria-hidden='true'
          className={cn(
            'size-2 shrink-0 rounded-full',
            liveSummary.open > 0
              ? 'bg-[var(--status-danger)]'
              : 'bg-[var(--brand-primary)]'
          )}
        />
        <span className='font-medium text-[var(--text-primary)]'>
          {liveSummary.isPageScoped ? (
            <>
              共{' '}
              <span className='font-mono-tabular font-semibold'>
                {liveSummary.total}
              </span>{' '}
              条异常发现 · 本页{' '}
              <span className='font-mono-tabular font-semibold'>
                {liveSummary.pageCount}
              </span>{' '}
              条中待处理{' '}
            </>
          ) : (
            <>
              当前视图{' '}
              <span className='font-mono-tabular font-semibold'>
                {liveSummary.pageCount}
              </span>{' '}
              条异常发现 · 待处理{' '}
            </>
          )}
          <span className='font-mono-tabular font-semibold'>
            {liveSummary.open}
          </span>{' '}
          条（{liveSummary.isPageScoped ? '本页分布：' : ''}费用突增{' '}
          <span className='font-mono-tabular font-semibold'>
            {liveSummary.spendSpike}
          </span>{' '}
          · 高频报错{' '}
          <span className='font-mono-tabular font-semibold'>
            {liveSummary.errorBurst}
          </span>{' '}
          · 高拒绝率{' '}
          <span className='font-mono-tabular'>{liveSummary.highReject}</span>
          {liveSummary.keyAbuse > 0
            ? ` · 密钥滥用 ${liveSummary.keyAbuse}`
            : ''}
          {liveSummary.ipBlockBurst > 0
            ? ` · IP 白名单拦截突增 ${liveSummary.ipBlockBurst}`
            : ''}
          ）
        </span>
      </div>
      <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
        自动滑动基线巡检 · 支持手动回放
      </span>
    </div>
  )
}
