import { useId, useState } from 'react'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import {
  type ChannelFailureBreakdown,
  type ChannelHealthGranularity,
  type ChannelHealthTimeseriesPoint,
} from '@/api/channel-health'
import {
  failureBreakdownRows,
  formatLatencyMs,
  formatPercent,
} from './channel-health-format'

type ChartMetric = 'complete_rate' | 'ttft' | 'cache_hit_rate' | 'failures'

const CHART_METRIC_LABELS: Record<ChartMetric, string> = {
  complete_rate: '完成率',
  ttft: '首字延迟 P50/P95',
  cache_hit_rate: 'KV 缓存命中',
  failures: '异常次数',
}

function shortTimeLabel(bucket: string, granularity: ChannelHealthGranularity) {
  const formatted = formatDateTime(bucket)
  if (granularity === 'minute') return formatted.slice(11, 16)
  if (granularity === 'day') return formatted.slice(0, 10)
  return formatted.slice(5, 16)
}

function buildPolyline(coords: Array<{ x: number; y: number }>) {
  if (coords.length === 0) return ''
  return coords
    .map(
      (pt, index) =>
        `${index === 0 ? 'M' : 'L'} ${pt.x.toFixed(1)} ${pt.y.toFixed(1)}`
    )
    .join(' ')
}

function failureBarColor(key: string, isClient: boolean): string {
  if (isClient) return 'var(--chart-series-neutral)'
  if (key === 'rate_limited_429' || key === 'stream_interrupted') {
    return '#f59e0b'
  }
  return '#e11d48'
}

function failureCountTextClass(key: string, isClient: boolean): string {
  if (isClient) return 'text-[var(--text-muted)]'
  if (key === 'rate_limited_429' || key === 'stream_interrupted') {
    return 'text-[var(--status-warning)]'
  }
  return 'text-[var(--status-danger)]'
}

const CORE_FAILURE_KEYS = new Set([
  'rate_limited_429',
  'timeout',
  'upstream_5xx',
  'stream_interrupted',
  'client_error',
])

export function ChannelHealthTimeseriesCharts({
  items,
  granularity,
  summaryFailures,
}: {
  items: ChannelHealthTimeseriesPoint[]
  granularity: ChannelHealthGranularity
  summaryFailures?: ChannelFailureBreakdown
}) {
  const [metric, setMetric] = useState<ChartMetric>('ttft')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const gradientId = useId().replace(/:/g, '')

  const svgWidth = 560
  const svgHeight = 175
  const plotLeft = 48
  const plotRight = 14
  const plotTop = 16
  const plotBottom = 142
  const plotWidth = svgWidth - plotLeft - plotRight
  const plotHeight = plotBottom - plotTop

  const primaryValues = items.map((point) => {
    if (metric === 'complete_rate') {
      const rate =
        point.complete_rate !== undefined
          ? point.complete_rate
          : point.request_count > 0
            ? 1 - point.error_rate
            : 0
      return (rate ?? 0) * 100
    }
    if (metric === 'cache_hit_rate') return (point.cache_hit_rate ?? 0) * 100
    if (metric === 'ttft') return point.p95_ttft_ms ?? point.avg_ttft_ms ?? 0
    return point.channel_failures_total ?? point.error_count
  })

  const secondaryValues =
    metric === 'ttft'
      ? items.map((point) => point.p50_ttft_ms ?? point.avg_ttft_ms ?? 0)
      : []

  const rawMax = Math.max(...primaryValues, ...secondaryValues, 0)
  const yMax =
    metric === 'complete_rate' || metric === 'cache_hit_rate'
      ? 100
      : rawMax <= 0
        ? metric === 'ttft'
          ? 1000
          : 4
        : Math.ceil(rawMax * 1.15)

  const stepX = items.length > 1 ? plotWidth / (items.length - 1) : 0
  const coords = items.map((point, index) => {
    const value = primaryValues[index] ?? 0
    const x =
      items.length === 1 ? plotLeft + plotWidth / 2 : plotLeft + index * stepX
    const y =
      plotBottom - (yMax > 0 ? Math.min(1, value / yMax) : 0) * plotHeight
    const secondary = secondaryValues[index]
    const y2 =
      secondary !== undefined
        ? plotBottom -
          (yMax > 0 ? Math.min(1, secondary / yMax) : 0) * plotHeight
        : undefined
    return { point, value, secondary, x, y, y2 }
  })

  const linePath = buildPolyline(coords)
  const secondaryPath =
    metric === 'ttft'
      ? buildPolyline(
          coords.map((item) => ({ x: item.x, y: item.y2 ?? plotBottom }))
        )
      : ''
  const areaPath =
    coords.length > 1
      ? `${linePath} L ${coords[coords.length - 1]!.x.toFixed(1)} ${plotBottom} L ${coords[0]!.x.toFixed(1)} ${plotBottom} Z`
      : ''

  const yTicks = [0, 0.33, 0.67, 1].map((frac) => ({
    value: yMax * frac,
    y: plotBottom - plotHeight * frac,
  }))
  const labelStride = Math.max(1, Math.ceil(items.length / 5))
  const hovered = hoveredIndex !== null ? coords[hoveredIndex] : null
  const allBreakdown = failureBreakdownRows(summaryFailures)
  const breakdown = allBreakdown.filter(
    (row) => row.count > 0 || CORE_FAILURE_KEYS.has(row.key)
  )
  const totalFailures = allBreakdown.reduce((sum, row) => sum + row.count, 0)
  const maxFailure = Math.max(...breakdown.map((row) => row.count), 1)

  const formatTick = (val: number) => {
    if (metric === 'complete_rate' || metric === 'cache_hit_rate') {
      return `${Math.round(val)}%`
    }
    if (metric === 'ttft') {
      return val >= 1000
        ? `${(val / 1000).toFixed(1)}s`
        : `${Math.round(val)}ms`
    }
    return String(Math.round(val))
  }

  return (
    <div className='space-y-5'>
      <div className='token-card space-y-3 p-4'>
        <div className='flex flex-wrap items-center justify-between gap-2'>
          <div
            className='inline-flex flex-wrap items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-1'
            role='group'
            aria-label='健康趋势指标'
          >
            {(
              ['complete_rate', 'ttft', 'cache_hit_rate', 'failures'] as const
            ).map((item) => (
              <button
                key={item}
                type='button'
                aria-pressed={metric === item}
                onClick={() => setMetric(item)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-[11.5px] transition-colors',
                  metric === item
                    ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-2xs'
                    : 'font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {CHART_METRIC_LABELS[item]}
              </button>
            ))}
          </div>

          {metric === 'ttft' && (
            <div className='flex items-center gap-3 text-[11.5px] text-[var(--text-muted)]'>
              <span className='inline-flex items-center gap-1.5'>
                <span className='inline-block h-0.5 w-3.5 bg-[var(--brand-primary)]' />
                P95
              </span>
              <span className='inline-flex items-center gap-1.5'>
                <span className='inline-block h-0.5 w-3.5 border-t-2 border-dashed border-[var(--text-muted)]' />
                P50
              </span>
            </div>
          )}
        </div>

        {items.length === 0 ? (
          <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-6 text-center text-[13px] text-[var(--text-muted)]'>
            所选时间窗口内暂无该渠道的分桶聚合数据。
          </p>
        ) : (
          <div
            className='relative w-full overflow-x-auto'
            onMouseLeave={() => setHoveredIndex(null)}
          >
            {hovered && (
              <div
                className='pointer-events-none absolute top-1 z-10 rounded-lg border border-[var(--chart-tooltip-border)] bg-[var(--chart-tooltip-bg)] px-3 py-2 text-[11.5px] text-white shadow-lg'
                style={{
                  left: `${Math.min(58, Math.max(6, (hovered.x / svgWidth) * 100 - 12))}%`,
                }}
              >
                <div className='font-mono-tabular font-semibold text-white'>
                  {formatDateTime(hovered.point.bucket, true)}
                </div>
                <div className='font-mono-tabular mt-1 space-y-0.5 text-[11px] text-gray-200'>
                  <div>
                    完成率{' '}
                    {formatPercent(
                      hovered.point.complete_rate ??
                        (hovered.point.request_count > 0
                          ? 1 - hovered.point.error_rate
                          : null)
                    )}
                    （
                    {hovered.point.complete_deliveries ??
                      hovered.point.request_count - hovered.point.error_count}
                    /
                    {hovered.point.attempts_total ??
                      hovered.point.request_count}
                    ）
                  </div>
                  <div>
                    P50 / P95 首字：
                    {formatLatencyMs(
                      hovered.point.p50_ttft_ms ?? hovered.point.avg_ttft_ms
                    )}{' '}
                    / {formatLatencyMs(hovered.point.p95_ttft_ms)}
                  </div>
                  <div>
                    KV 缓存 {formatPercent(hovered.point.cache_hit_rate)} · 异常{' '}
                    {hovered.point.channel_failures_total ??
                      hovered.point.error_count}{' '}
                    次
                  </div>
                </div>
              </div>
            )}

            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className='h-[175px] w-full min-w-[420px] select-none'
              role='img'
              aria-label={`渠道健康趋势：${CHART_METRIC_LABELS[metric]}`}
            >
              <defs>
                <linearGradient
                  id={`ch-health-${gradientId}`}
                  x1='0'
                  y1='0'
                  x2='0'
                  y2='1'
                >
                  <stop
                    offset='0%'
                    stopColor='var(--brand-primary)'
                    stopOpacity={0.18}
                  />
                  <stop
                    offset='100%'
                    stopColor='var(--brand-primary)'
                    stopOpacity={0.01}
                  />
                </linearGradient>
              </defs>

              {yTicks.map((tick, idx) => (
                <g key={idx}>
                  <line
                    x1={plotLeft}
                    x2={svgWidth - plotRight}
                    y1={tick.y}
                    y2={tick.y}
                    stroke={
                      idx === 0
                        ? 'var(--chart-grid-strong)'
                        : 'var(--chart-grid)'
                    }
                    strokeWidth={1}
                  />
                  <text
                    x={plotLeft - 6}
                    y={tick.y + 4}
                    textAnchor='end'
                    fill='var(--text-muted)'
                    className='font-mono-tabular text-[10.5px]'
                  >
                    {formatTick(tick.value)}
                  </text>
                </g>
              ))}

              {areaPath && (
                <path d={areaPath} fill={`url(#ch-health-${gradientId})`} />
              )}
              {linePath && (
                <path
                  d={linePath}
                  fill='none'
                  stroke='var(--brand-primary)'
                  strokeWidth={2.2}
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
              )}
              {secondaryPath && (
                <path
                  d={secondaryPath}
                  fill='none'
                  stroke='var(--text-muted)'
                  strokeWidth={1.8}
                  strokeDasharray='4 4'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
              )}

              {coords.map((item, index) => {
                const showLabel =
                  index === 0 ||
                  index === items.length - 1 ||
                  index % labelStride === 0
                const bandWidth =
                  items.length > 1 ? plotWidth / items.length : plotWidth
                return (
                  <g key={item.point.bucket}>
                    <circle
                      cx={item.x}
                      cy={item.y}
                      r={hoveredIndex === index ? 4 : 2.5}
                      fill={
                        hoveredIndex === index
                          ? 'var(--brand-primary)'
                          : 'var(--bg-surface)'
                      }
                      stroke='var(--brand-primary)'
                      strokeWidth={1.8}
                    />
                    {item.y2 !== undefined && (
                      <circle
                        cx={item.x}
                        cy={item.y2}
                        r={hoveredIndex === index ? 3.5 : 2}
                        fill='var(--text-muted)'
                      />
                    )}
                    {showLabel && (
                      <text
                        x={item.x}
                        y={plotBottom + 18}
                        textAnchor={
                          index === 0
                            ? 'start'
                            : index === items.length - 1
                              ? 'end'
                              : 'middle'
                        }
                        fill='var(--text-muted)'
                        className='font-mono-tabular text-[10.5px]'
                      >
                        {shortTimeLabel(item.point.bucket, granularity)}
                      </text>
                    )}
                    <rect
                      x={Math.max(plotLeft, item.x - bandWidth / 2)}
                      y={plotTop}
                      width={bandWidth}
                      height={plotHeight}
                      fill='transparent'
                      className='cursor-crosshair'
                      onMouseEnter={() => setHoveredIndex(index)}
                    />
                  </g>
                )
              })}
            </svg>
          </div>
        )}
      </div>

      <div className='token-card space-y-3 p-4'>
        <div className='flex items-center justify-between gap-2'>
          <h4 className='text-[13.5px] font-semibold text-[var(--text-primary)]'>
            窗口内异常分类
          </h4>
          <span className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
            共 {totalFailures} 次异常事件
          </span>
        </div>
        <div className='space-y-2.5 text-[12.5px]'>
          {breakdown.map((row) => (
            <div key={row.key} className='space-y-1'>
              <div className='flex items-center justify-between gap-2'>
                <span
                  className={
                    row.isClient
                      ? 'text-[var(--text-muted)]'
                      : 'text-[var(--text-secondary)]'
                  }
                >
                  {row.label}
                  {row.isClient ? '（非渠道故障）' : ''}
                </span>
                <span
                  className={cn(
                    'font-mono-tabular font-semibold',
                    row.count > 0
                      ? failureCountTextClass(row.key, row.isClient)
                      : 'text-[var(--text-muted)]'
                  )}
                >
                  {row.count}
                </span>
              </div>
              <div className='h-2 w-full overflow-hidden rounded-full bg-[var(--bg-surface-muted)]'>
                <div
                  className='h-full rounded-full transition-all'
                  style={{
                    width: `${row.count > 0 ? Math.max(3, (row.count / maxFailure) * 100) : 0}%`,
                    backgroundColor:
                      row.count > 0
                        ? failureBarColor(row.key, row.isClient)
                        : 'transparent',
                  }}
                />
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  )
}
