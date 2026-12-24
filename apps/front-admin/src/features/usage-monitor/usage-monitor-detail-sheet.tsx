import { type AdminUsageMonitorFinding } from '@/api/observability'
import { formatDateTime } from '@/lib/datetime'
import { formatCurrencyAtoms, type CurrencyRegistry } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'

type MetricTile = {
  label: string
  value: string
  tone: 'neutral' | 'danger' | 'brand'
}

function readNumberMetric(
  metrics: Record<string, unknown>,
  keys: readonly string[]
): number | null {
  for (const key of keys) {
    const raw = metrics[key]
    if (typeof raw === 'number' && Number.isFinite(raw)) return raw
    if (typeof raw === 'string' && raw.trim() !== '') {
      const parsed = Number(raw)
      if (Number.isFinite(parsed)) return parsed
    }
  }
  return null
}

function readAtomsMetric(
  metrics: Record<string, unknown>,
  keys: readonly string[]
): string | null {
  for (const key of keys) {
    const raw = metrics[key]
    if (typeof raw === 'string' && /^-?\d+$/.test(raw)) return raw
  }
  return null
}

function extractHighlightTiles(
  finding: AdminUsageMonitorFinding,
  registry: CurrencyRegistry
): MetricTile[] {
  const m = finding.metrics as Record<string, unknown>
  const tiles: MetricTile[] = []

  const baselineAvgPerMinAtoms = readAtomsMetric(m, [
    'baseline_avg_per_minute_atoms',
  ])
  const baselineAtoms =
    baselineAvgPerMinAtoms ??
    readAtomsMetric(m, [
      'baseline_atoms',
      'baseline_hourly_atoms',
      'min_spend_threshold_atoms',
    ])
  const observedAtoms = readAtomsMetric(m, [
    'minute_spend_atoms',
    'current_atoms',
    'observed_atoms',
  ])
  const baselineHourlyUsd = readNumberMetric(m, ['baseline_hourly_usd'])
  const observedHourlyUsd = readNumberMetric(m, ['observed_hourly_usd'])
  const multiplier = readNumberMetric(m, [
    'multiplier_observed',
    'multiplier',
    'spike_ratio',
  ])

  if (baselineAtoms) {
    tiles.push({
      label: baselineAvgPerMinAtoms ? '分钟均值基线' : '基线 / 阈值',
      value: formatCurrencyAtoms(baselineAtoms, 'USD', { registry }),
      tone: 'neutral',
    })
  } else if (baselineHourlyUsd !== null) {
    tiles.push({
      label: '小时基线',
      value: `$${baselineHourlyUsd.toFixed(2)}/h`,
      tone: 'neutral',
    })
  }
  if (observedAtoms) {
    tiles.push({
      label: '当前窗口观测',
      value: formatCurrencyAtoms(observedAtoms, 'USD', { registry }),
      tone: 'danger',
    })
  } else if (observedHourlyUsd !== null) {
    tiles.push({
      label: '当前窗口观测',
      value: `$${observedHourlyUsd.toFixed(2)}/h`,
      tone: 'danger',
    })
  }
  if (multiplier !== null) {
    tiles.push({
      label: '突增倍率',
      value: `${multiplier.toFixed(2)}x`,
      tone: 'brand',
    })
  }

  if (tiles.length === 0) {
    const errorCount = readNumberMetric(m, [
      'error_count',
      'errors',
      'blocked_count',
      'rejected_count',
    ])
    const threshold = readNumberMetric(m, ['threshold', 'min_requests'])
    const rejectBps = readNumberMetric(m, ['reject_rate_bps'])
    const totalReq = readNumberMetric(m, ['request_count', 'total_requests'])

    if (threshold !== null) {
      tiles.push({
        label: '触发阈值',
        value: threshold.toLocaleString(),
        tone: 'neutral',
      })
    }
    if (errorCount !== null) {
      tiles.push({
        label: '异常计数',
        value: errorCount.toLocaleString(),
        tone: 'danger',
      })
    }
    if (rejectBps !== null) {
      tiles.push({
        label: '拒绝率',
        value: `${(rejectBps / 100).toFixed(1)}%`,
        tone: 'brand',
      })
    } else if (totalReq !== null) {
      tiles.push({
        label: '窗口请求数',
        value: totalReq.toLocaleString(),
        tone: 'brand',
      })
    }
  }

  return tiles.slice(0, 3)
}

type UsageMonitorDetailSheetProps = {
  finding: AdminUsageMonitorFinding | null
  registry: CurrencyRegistry
  isUpdating: boolean
  onClose: () => void
  onAcknowledge: (finding: AdminUsageMonitorFinding) => void
  onRequestResolve: (finding: AdminUsageMonitorFinding) => void
}

export function UsageMonitorDetailSheet({
  finding,
  registry,
  isUpdating,
  onClose,
  onAcknowledge,
  onRequestResolve,
}: UsageMonitorDetailSheetProps) {
  const highlightTiles = finding ? extractHighlightTiles(finding, registry) : []

  return (
    <DetailSheet
      open={Boolean(finding)}
      onClose={onClose}
      size='sm'
      title='异常用量指标详情'
      copyableId={finding?.id}
      badge={
        finding ? (
          <StatusBadge domain='usageMonitorStatus' value={finding.status} dot />
        ) : undefined
      }
      description={
        finding
          ? `${finding.rule_code} · ${formatDateTime(finding.window_start)} 至 ${formatDateTime(finding.window_end)}`
          : ''
      }
      footer={
        finding && finding.status !== 'RESOLVED' ? (
          <>
            {finding.status === 'OPEN' && (
              <Button
                type='button'
                variant='outline'
                disabled={isUpdating}
                onClick={() => onAcknowledge(finding)}
              >
                确认已知
              </Button>
            )}
            <Button
              type='button'
              disabled={isUpdating}
              onClick={() => onRequestResolve(finding)}
            >
              标为已解决
            </Button>
          </>
        ) : undefined
      }
    >
      {finding && (
        <div className='space-y-5'>
          <section className='token-well divide-y divide-[var(--border-subtle)] overflow-hidden text-[12.5px]'>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>发现 ID</span>
              <CopyableText
                value={finding.id}
                className='max-w-none font-medium text-[var(--text-primary)]'
              />
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>组织 ID</span>
              <div className='flex min-w-0 items-center justify-end gap-2'>
                {finding.organization_name && (
                  <span className='truncate font-semibold text-[var(--text-primary)]'>
                    {finding.organization_name}
                  </span>
                )}
                <CopyableText
                  value={finding.organization_id}
                  className='max-w-52 text-[12px] text-[var(--text-secondary)]'
                />
              </div>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                API Key ID
              </span>
              {finding.api_key_id ? (
                <div className='flex min-w-0 items-center justify-end gap-2'>
                  {finding.api_key_name && (
                    <span className='font-mono-tabular truncate text-[12px] font-medium text-[var(--text-primary)]'>
                      {finding.api_key_name}
                    </span>
                  )}
                  <CopyableText
                    value={finding.api_key_id}
                    className='max-w-52 text-[12px] text-[var(--text-secondary)]'
                  />
                </div>
              ) : (
                <span className='text-[var(--text-muted)]'>—</span>
              )}
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                规则 / 等级
              </span>
              <div className='flex flex-wrap items-center justify-end gap-1.5'>
                <StatusBadge
                  domain='usageMonitorSeverity'
                  value={finding.severity}
                  dot
                />
                <StatusBadge
                  domain='usageMonitorRule'
                  value={finding.rule_code}
                />
              </div>
            </div>
            {finding.resolved_at && (
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  解决时间
                </span>
                <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                  {formatDateTime(finding.resolved_at, true)}
                </span>
              </div>
            )}
          </section>

          {highlightTiles.length > 0 && (
            <section
              className={cn(
                'grid gap-3',
                highlightTiles.length === 1
                  ? 'grid-cols-1'
                  : highlightTiles.length === 2
                    ? 'grid-cols-2'
                    : 'grid-cols-3'
              )}
            >
              {highlightTiles.map((tile) => (
                <div
                  key={tile.label}
                  className={cn(
                    'rounded-xl border p-3.5',
                    tile.tone === 'danger' &&
                      'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)]',
                    tile.tone === 'brand' &&
                      'border-[var(--brand-border)] bg-[var(--brand-soft)]',
                    tile.tone === 'neutral' &&
                      'border-[var(--border-subtle)] bg-[var(--bg-surface)]'
                  )}
                >
                  <div
                    className={cn(
                      'text-[11.5px] font-medium',
                      tile.tone === 'danger' && 'text-[var(--status-danger)]',
                      tile.tone === 'brand' && 'text-[var(--brand-on-soft)]',
                      tile.tone === 'neutral' && 'text-[var(--text-muted)]'
                    )}
                  >
                    {tile.label}
                  </div>
                  <div
                    className={cn(
                      'font-kpi-tabular mt-1 text-[18px] font-bold whitespace-nowrap',
                      tile.tone === 'danger' && 'text-[var(--status-danger)]',
                      tile.tone === 'brand' && 'text-[var(--brand-text)]',
                      tile.tone === 'neutral' && 'text-[var(--text-primary)]'
                    )}
                  >
                    {tile.value}
                  </div>
                </div>
              ))}
            </section>
          )}

          <section className='space-y-2'>
            <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
              原始指标快照{' '}
              <span className='font-mono-tabular text-[12px] font-normal text-[var(--text-muted)]'>
                metrics
              </span>
            </h3>
            <JsonView title='metrics' value={finding.metrics} />
          </section>
        </div>
      )}
    </DetailSheet>
  )
}
