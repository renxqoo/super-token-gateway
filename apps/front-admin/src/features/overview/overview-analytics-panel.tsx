import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { channelHealthApi, opsApi } from '@/api'
import { RadialGauge } from '@gateway/console-ui/display/radial-gauge'
import { buildMonotonePath } from '@gateway/console-ui/display/svg-path'
import {
  atomsToDecimal,
  formatCurrencyAtoms,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { ArrowUpRight } from 'lucide-react'
import { type AnalyticsGroupBy, type DashboardOverview } from '@/api/ops'
import { useCurrencies } from '@/hooks/use-currencies'
import { ProviderBadge } from '@/components/display/provider-badge'
import {
  fillHourlyPulseSeries,
  pickEvenTickIndices,
  splitContiguousSegments,
} from './overview-ttft-helpers'

const RANK_OPTIONS: readonly { value: AnalyticsGroupBy; label: string }[] = [
  { value: 'model', label: '按模型' },
  { value: 'channel', label: '按渠道' },
  { value: 'org', label: '按组织' },
]

function ratioPct(part: number, total: number): number {
  if (total <= 0) return 100
  return Math.round((part / total) * 100)
}

type OverviewAnalyticsPanelProps = {
  from: string
  to: string
  overview: DashboardOverview
}

export function OverviewAnalyticsPanel({
  from,
  to,
  overview,
}: OverviewAnalyticsPanelProps) {
  const { registry } = useCurrencies()
  const [groupBy, setGroupBy] = useState<AnalyticsGroupBy>('model')

  const rankQuery = useQuery({
    queryKey: ['admin-analytics-timeseries', from, to, groupBy],
    queryFn: () =>
      opsApi.getAnalyticsTimeseries({ from, to, group_by: groupBy }),
    retry: false,
  })

  const pulseQuery = useQuery({
    queryKey: ['admin-overview-ttft-pulse'],
    queryFn: () =>
      channelHealthApi.getTimeseries({ window: '24h', granularity: 'hour' }),
    retry: false,
    staleTime: 30_000,
  })

  const reportingCurrency =
    rankQuery.data?.reporting_base_currency ??
    overview.reporting_summary?.currency ??
    overview.reporting_base_currency ??
    'USD'

  const topRows = useMemo(() => {
    const rows = rankQuery.data?.breakdown ?? []
    const top = rows.slice(0, 5).map((row) => {
      const rev = Math.max(
        0,
        Number(
          atomsToDecimal(row.net_revenue_reporting_atoms, reportingCurrency, {
            registry,
          })
        )
      )
      const cost = Math.max(
        0,
        Number(
          atomsToDecimal(row.supplier_cost_reporting_atoms, reportingCurrency, {
            registry,
          })
        )
      )
      const margin = Number(
        atomsToDecimal(row.gross_margin_reporting_atoms, reportingCurrency, {
          registry,
        })
      )
      const marginPct = rev > 0 ? (margin / rev) * 100 : 0
      return { row, rev, cost, margin, marginPct }
    })
    const maxRev = top.reduce((m, item) => Math.max(m, item.rev), 0) || 1
    return top.map((item) => ({
      ...item,
      totalBarPct: Math.max(4, Math.min(100, (item.rev / maxRev) * 100)),
      costRatio:
        item.rev > 0
          ? Math.max(0, Math.min(100, (item.cost / item.rev) * 100))
          : 50,
    }))
  }, [rankQuery.data, reportingCurrency, registry])

  const pulsePoints = useMemo(
    () => fillHourlyPulseSeries(pulseQuery.data),
    [pulseQuery.data]
  )

  const latestPulse = useMemo(() => {
    for (let idx = pulsePoints.length - 1; idx >= 0; idx -= 1) {
      const point = pulsePoints[idx]!
      if (point.hasData && point.ttft !== null) return point
    }
    return undefined
  }, [pulsePoints])

  const maxTtft = Math.max(
    150,
    pulsePoints.reduce((m, p) => Math.max(m, p.ttft ?? 0), 0) * 1.15
  )

  const ttftCoords = pulsePoints.map((p, idx) => {
    const x =
      pulsePoints.length <= 1
        ? 280
        : 44 + (idx / (pulsePoints.length - 1)) * 476
    const y =
      p.ttft !== null ? 88 - (Math.min(p.ttft, maxTtft) / maxTtft) * 72 : null
    const errY =
      p.errPct !== null ? 86.5 - (Math.min(p.errPct, 20) / 20) * 70.5 : null
    return { x, y, errY, label: p.label, bucketMs: p.bucketMs }
  })

  const ttftSegments = splitContiguousSegments(ttftCoords, (c) =>
    c.y !== null ? { x: c.x, y: c.y } : null
  )
  const errSegments = splitContiguousSegments(ttftCoords, (c) =>
    c.errY !== null ? { x: c.x, y: c.errY } : null
  )
  const tickIndices = new Set(pickEvenTickIndices(ttftCoords.length, 5))
  const hasAnySample = ttftSegments.length > 0 || errSegments.length > 0

  const chHealth = overview.channel_health
  const orgHealth = overview.organizations

  return (
    <section className='grid grid-cols-12 items-stretch gap-5'>
      <div className='token-card col-span-12 flex flex-col justify-start p-6 xl:col-span-6'>
        <div className='mb-5 flex flex-wrap items-center justify-between gap-3'>
          <div>
            <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
              Top 维度营收与毛利排行
            </h2>
            <div className='mt-1 flex items-center gap-3 text-[12px] text-[var(--text-muted)]'>
              <span className='inline-flex items-center gap-1.5'>
                <span className='size-2 rounded-full bg-[var(--chart-series-1)]' />
                上游成本
              </span>
              <span className='inline-flex items-center gap-1.5'>
                <span className='size-2 rounded-full bg-[var(--status-success)]' />
                综合毛利
              </span>
            </div>
          </div>
          <div className='flex shrink-0 items-center gap-2.5'>
            <div
              role='group'
              aria-label='排行维度切换'
              className='flex h-8 items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'
            >
              {RANK_OPTIONS.map((option) => (
                <button
                  key={option.value}
                  type='button'
                  onClick={() => setGroupBy(option.value)}
                  className={cn(
                    'h-full rounded-md px-2.5 text-[12px] whitespace-nowrap transition-colors',
                    groupBy === option.value
                      ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-xs'
                      : 'border border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                  )}
                >
                  {option.label}
                </button>
              ))}
            </div>
            <Link
              to='/request-logs'
              search={{ tab: 'charges' } as never}
              className='inline-flex items-center gap-0.5 text-[12px] font-semibold whitespace-nowrap text-[var(--brand-text)] hover:underline'
            >
              <span>明细报表</span>
              <ArrowUpRight className='size-3.5' />
            </Link>
          </div>
        </div>

        {topRows.length === 0 ? (
          <div className='flex flex-1 items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] py-10 text-[13px] text-[var(--text-muted)]'>
            所选时间范围内暂无用量排行数据
          </div>
        ) : (
          <div className='space-y-4'>
            {topRows.map(({ row, marginPct, totalBarPct, costRatio }, idx) => (
              <div key={row.key} className='space-y-1.5'>
                <div className='flex items-center justify-between gap-2 text-[12.5px]'>
                  <span className='font-mono-tabular inline-flex min-w-0 items-center gap-2 font-semibold text-[var(--text-primary)]'>
                    {groupBy !== 'org' && (
                      <ProviderBadge
                        provider={row.secondary_label ?? row.label}
                      />
                    )}
                    <span className='text-[var(--text-muted)]'>{idx + 1}.</span>
                    <span className='truncate'>{row.label}</span>
                  </span>
                  <span className='font-mono-tabular shrink-0 whitespace-nowrap'>
                    <strong className='text-[var(--text-primary)]'>
                      {formatCurrencyAtoms(
                        row.net_revenue_reporting_atoms,
                        reportingCurrency,
                        { registry }
                      )}
                    </strong>
                    <span className='mx-1.5 text-[var(--border-strong)]'>
                      ·
                    </span>
                    <span
                      className={cn(
                        'font-semibold',
                        marginPct < 0
                          ? 'text-[var(--status-danger)]'
                          : 'text-[var(--status-success)]'
                      )}
                    >
                      毛利 {marginPct.toFixed(1)}%
                    </span>
                  </span>
                </div>
                <div className='flex h-2.5 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'>
                  <div
                    className='flex h-full overflow-hidden rounded-full'
                    style={{ width: `${totalBarPct}%` }}
                  >
                    <div
                      className='h-full bg-[var(--chart-series-1)]'
                      style={{ width: `${costRatio}%` }}
                    />
                    <div
                      className='h-full bg-[var(--status-success)]'
                      style={{ width: `${Math.max(0, 100 - costRatio)}%` }}
                    />
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className='token-card col-span-12 flex flex-col justify-between p-6 xl:col-span-6'>
        <div className='mb-4 flex flex-wrap items-center justify-between gap-2'>
          <div>
            <h2 className='text-[15px] font-semibold text-[var(--text-primary)]'>
              供给与延迟健康脉搏
            </h2>
            <p className='mt-0.5 text-[12px] text-[var(--text-muted)]'>
              渠道池可用率、密钥冷却水位与 24h P95 首字延迟
            </p>
          </div>
          {latestPulse && latestPulse.ttft !== null && (
            <span className='font-mono-tabular shrink-0 rounded-full border border-[var(--status-success-border)] bg-[var(--status-success-bg)] px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap text-[var(--status-success)]'>
              当前 P95 {Math.round(latestPulse.ttft)}ms · 异常{' '}
              {(latestPulse.errPct ?? 0).toFixed(2)}%
            </span>
          )}
        </div>

        <div className='grid grid-cols-1 gap-3 border-b border-[var(--border-subtle)] pb-5 sm:grid-cols-3'>
          <RadialGauge
            percent={ratioPct(
              chHealth.channels_enabled,
              chHealth.channels_total
            )}
            label='启用渠道'
            ratio={`${chHealth.channels_enabled} / ${chHealth.channels_total}`}
            sublabel={
              chHealth.channels_auto_disabled > 0
                ? `熔断停用 ${chHealth.channels_auto_disabled}`
                : '运行正常'
            }
            sublabelTone={
              chHealth.channels_auto_disabled > 0 ? 'danger' : 'success'
            }
            tone='brand'
          />
          <RadialGauge
            percent={ratioPct(chHealth.keys_healthy, chHealth.keys_total)}
            label='健康密钥池'
            ratio={`${chHealth.keys_healthy} / ${chHealth.keys_total}`}
            sublabel={
              chHealth.keys_cooling_down > 0
                ? `冷却中 ${chHealth.keys_cooling_down}`
                : '无冷却密钥'
            }
            sublabelTone={
              chHealth.keys_cooling_down > 0 ? 'warning' : 'success'
            }
            tone='success'
          />
          <RadialGauge
            percent={ratioPct(orgHealth.active, orgHealth.total)}
            label='活跃组织'
            ratio={`${orgHealth.active} / ${orgHealth.total}`}
            sublabel={
              orgHealth.frozen_debt > 0
                ? `欠费冻结 ${orgHealth.frozen_debt}`
                : `停用 ${orgHealth.disabled}`
            }
            sublabelTone={orgHealth.frozen_debt > 0 ? 'danger' : 'muted'}
            tone='info'
          />
        </div>

        <div className='pt-4'>
          <div className='mb-2 flex items-center justify-between text-[12px]'>
            <span className='font-semibold text-[var(--text-primary)]'>
              24h P95 首字延迟 (TTFT) &amp; 异常率趋势
            </span>
            <div className='flex items-center gap-3 text-[var(--text-muted)]'>
              <span className='flex items-center gap-1.5'>
                <span className='h-0.5 w-2.5 rounded-full bg-[var(--chart-series-2)]' />
                P95 TTFT (ms)
              </span>
              <span className='flex items-center gap-1.5'>
                <span className='h-0.5 w-2.5 rounded-full bg-[var(--status-danger)]' />
                异常率 (%)
              </span>
            </div>
          </div>

          {!hasAnySample || ttftCoords.length < 2 ? (
            <div className='flex h-[112px] items-center justify-center rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[12px] text-[var(--text-muted)]'>
              近 24 小时暂无延迟采样点
            </div>
          ) : (
            <svg
              className='h-[116px] w-full'
              viewBox='0 0 540 116'
              fill='none'
              role='img'
              aria-label='24小时首字延迟与异常率趋势图'
            >
              <defs>
                <linearGradient id='ovSkyArea' x1='0' y1='0' x2='0' y2='1'>
                  <stop
                    offset='0%'
                    stopColor='var(--chart-series-2)'
                    stopOpacity='0.16'
                  />
                  <stop
                    offset='100%'
                    stopColor='var(--chart-series-2)'
                    stopOpacity='0'
                  />
                </linearGradient>
              </defs>
              {[1, 0.5, 0].map((ratio) => {
                const y = 88 - ratio * 72
                return (
                  <g key={ratio}>
                    <line
                      x1='36'
                      y1={y}
                      x2='524'
                      y2={y}
                      stroke={
                        ratio === 0
                          ? 'var(--chart-grid-strong)'
                          : 'var(--chart-grid)'
                      }
                      strokeWidth='1'
                    />
                    <text
                      x='30'
                      y={y + 4}
                      textAnchor='end'
                      fill='var(--text-muted)'
                      fontSize='10.5'
                      fontFamily='JetBrains Mono, monospace'
                    >
                      {Math.round(ratio * maxTtft)}
                    </text>
                  </g>
                )
              })}
              {ttftSegments.map((segment, segIdx) => {
                if (segment.length === 1) {
                  const pt = segment[0]!
                  return (
                    <circle
                      key={`ttft-dot-${segIdx}`}
                      cx={pt.x}
                      cy={pt.y}
                      r='3'
                      fill='var(--chart-series-2)'
                    />
                  )
                }
                const line = buildMonotonePath(segment, { minY: 16, maxY: 88 })
                const area = `${line} L${segment[segment.length - 1]!.x.toFixed(1)} 88 L${segment[0]!.x.toFixed(1)} 88 Z`
                return (
                  <g key={`ttft-seg-${segIdx}`}>
                    <path d={area} fill='url(#ovSkyArea)' />
                    <path
                      d={line}
                      stroke='var(--chart-series-2)'
                      strokeWidth='2'
                      strokeLinecap='round'
                      strokeLinejoin='round'
                    />
                  </g>
                )
              })}
              {errSegments.map((segment, segIdx) => {
                if (segment.length === 1) {
                  const pt = segment[0]!
                  return (
                    <circle
                      key={`err-dot-${segIdx}`}
                      cx={pt.x}
                      cy={pt.y}
                      r='2.5'
                      fill='var(--status-danger)'
                    />
                  )
                }
                const line = buildMonotonePath(segment, {
                  minY: 16,
                  maxY: 86.5,
                })
                return (
                  <path
                    key={`err-seg-${segIdx}`}
                    d={line}
                    stroke='var(--status-danger)'
                    strokeWidth='1.5'
                    strokeDasharray='3 3'
                    strokeLinecap='round'
                  />
                )
              })}
              {ttftCoords
                .filter((_, i) => tickIndices.has(i))
                .map((c) => (
                  <text
                    key={`${c.bucketMs}-${c.label}`}
                    x={c.x}
                    y='106'
                    textAnchor='middle'
                    fill='var(--text-muted)'
                    fontSize='10.5'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {c.label}
                  </text>
                ))}
            </svg>
          )}
        </div>
      </div>
    </section>
  )
}
