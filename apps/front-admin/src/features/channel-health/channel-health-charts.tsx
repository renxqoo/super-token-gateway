import { useId, useState } from 'react'
import {
  type ChannelFailureBreakdown,
  type ChannelHealthGranularity,
  type ChannelHealthTimeseriesPoint,
} from '@/api/channel-health'
import { formatDateTime } from '@/lib/datetime'
import { cn } from '@/lib/utils'
import {
  failureBreakdownRows,
  formatLatencyMs,
  formatPercent,
} from './channel-health-format'

type ChartMetric = 'complete_rate' | 'ttft' | 'cache_hit_rate' | 'failures'

const chartMetricLabels: Record<ChartMetric, string> = {
  complete_rate: '完成率',
  ttft: '首字延迟 (P50 / P95)',
  cache_hit_rate: 'KV 缓存命中率',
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

export function ChannelHealthTimeseriesCharts({
  items,
  granularity,
  summaryFailures,
}: {
  items: ChannelHealthTimeseriesPoint[]
  granularity: ChannelHealthGranularity
  summaryFailures?: ChannelFailureBreakdown
}) {
  const [metric, setMetric] = useState<ChartMetric>('complete_rate')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const gradientId = useId().replace(/:/g, '')

  const svgWidth = 760
  const svgHeight = 200
  const plotLeft = 52
  const plotRight = 18
  const plotTop = 14
  const plotBottom = 168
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

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
    value: yMax * frac,
    y: plotBottom - plotHeight * frac,
  }))
  const labelStride = Math.max(1, Math.ceil(items.length / 6))
  const hovered = hoveredIndex !== null ? coords[hoveredIndex] : null
  const breakdown = failureBreakdownRows(summaryFailures)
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
    <div className='space-y-6'>
      <div className='space-y-3'>
        <div
          className='inline-flex flex-wrap items-center rounded-lg bg-muted p-0.5'
          role='group'
          aria-label='健康趋势指标'
        >
          {(
            ['complete_rate', 'ttft', 'cache_hit_rate', 'failures'] as const
          ).map((item) => (
            <button
              key={item}
              type='button'
              onClick={() => setMetric(item)}
              className={cn(
                'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                metric === item
                  ? 'bg-background text-foreground shadow-xs'
                  : 'text-muted-foreground hover:text-foreground'
              )}
            >
              {chartMetricLabels[item]}
            </button>
          ))}
        </div>

        {items.length === 0 ? (
          <p className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
            所选时间窗口内暂无该渠道的分桶聚合数据。
          </p>
        ) : (
          <div
            className='relative w-full overflow-x-auto'
            onMouseLeave={() => setHoveredIndex(null)}
          >
            {hovered && (
              <div
                className='pointer-events-none absolute top-2 z-10 rounded-lg border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-md backdrop-blur-xs'
                style={{
                  left: `${Math.min(62, Math.max(8, (hovered.x / svgWidth) * 100 - 12))}%`,
                }}
              >
                <div className='font-medium text-foreground'>
                  {formatDateTime(hovered.point.bucket, true)}
                </div>
                <div className='mt-1 space-y-0.5 font-mono text-[11px]'>
                  <div>
                    完成率：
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
                    缓存命中率：{formatPercent(hovered.point.cache_hit_rate)} ·
                    异常{' '}
                    {hovered.point.channel_failures_total ??
                      hovered.point.error_count}{' '}
                    次
                  </div>
                </div>
              </div>
            )}

            <svg
              viewBox={`0 0 ${svgWidth} ${svgHeight}`}
              className='h-52 w-full min-w-[440px] select-none'
              role='img'
              aria-label={`渠道健康趋势：${chartMetricLabels[metric]}`}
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
                    stopColor='var(--chart-1)'
                    stopOpacity={0.2}
                  />
                  <stop
                    offset='100%'
                    stopColor='var(--chart-1)'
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
                    className={idx === 0 ? 'stroke-border' : 'stroke-border/60'}
                    strokeDasharray={idx === 0 ? undefined : '3 3'}
                    strokeWidth={1}
                  />
                  <text
                    x={plotLeft - 6}
                    y={tick.y + 4}
                    textAnchor='end'
                    className='fill-muted-foreground font-mono text-[10px]'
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
                  stroke='var(--chart-1)'
                  strokeWidth={2}
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
              )}
              {secondaryPath && (
                <path
                  d={secondaryPath}
                  fill='none'
                  stroke='var(--chart-2)'
                  strokeWidth={1.75}
                  strokeDasharray='4 3'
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
                          ? 'var(--chart-1)'
                          : 'var(--background)'
                      }
                      stroke='var(--chart-1)'
                      strokeWidth={1.75}
                    />
                    {item.y2 !== undefined && (
                      <circle
                        cx={item.x}
                        cy={item.y2}
                        r={hoveredIndex === index ? 3.5 : 2}
                        fill='var(--chart-2)'
                      />
                    )}
                    {showLabel && (
                      <text
                        x={item.x}
                        y={plotBottom + 16}
                        textAnchor={
                          index === 0
                            ? 'start'
                            : index === items.length - 1
                              ? 'end'
                              : 'middle'
                        }
                        className='fill-muted-foreground font-mono text-[10px]'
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
            {metric === 'ttft' && (
              <div className='mt-1 flex items-center gap-4 text-xs text-muted-foreground'>
                <span className='inline-flex items-center gap-1.5'>
                  <span className='inline-block h-0.5 w-4 bg-chart-1' />
                  P95 首字延迟
                </span>
                <span className='inline-flex items-center gap-1.5'>
                  <span className='inline-block h-0.5 w-4 border-b-2 border-dashed border-chart-2' />
                  P50 首字延迟
                </span>
              </div>
            )}
          </div>
        )}
      </div>

      <div className='space-y-2.5'>
        <h4 className='text-sm font-medium'>窗口内异常分类明细</h4>
        <div className='space-y-2'>
          {breakdown.map((row) => (
            <div key={row.key} className='space-y-1'>
              <div className='flex items-center justify-between text-xs'>
                <span
                  className={
                    row.isClient ? 'text-muted-foreground' : 'text-foreground'
                  }
                >
                  {row.label}
                  {row.isClient ? '（非渠道故障）' : ''}
                </span>
                <span className='font-mono text-muted-foreground'>
                  {row.count}
                </span>
              </div>
              <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                <div
                  className={cn(
                    'h-full rounded-full transition-all',
                    row.isClient
                      ? 'bg-muted-foreground/40'
                      : row.count > 0
                        ? 'bg-destructive/75'
                        : 'bg-transparent'
                  )}
                  style={{
                    width: `${row.count > 0 ? Math.max(3, (row.count / maxFailure) * 100) : 0}%`,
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
