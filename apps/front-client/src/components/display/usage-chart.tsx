import { useId, useMemo, useState } from 'react'
import { useCurrencyRegistry } from '@gateway/console-ui/lib/currency-registry'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { type CurrencyCatalog } from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { usageBucketLayout, type SettlementCurrency } from '@gateway/kernel'
import { type UsageChartPoint } from '@/api/billing'
import {
  buildContinuousSeries,
  buildMonotonePath,
  chartMetricLabels,
  combineUsage,
  emptyChartPoint,
  formatAxisTick,
  formatChartValue,
  niceAxisMax,
  pointMetric,
  shortChartLabel,
  type ChartMetric,
} from './usage-chart-series'

export function UsageChart({
  items,
  currency,
  granularity,
  currencies,
  fromDay,
  toDay,
}: {
  items: UsageChartPoint[]
  currency: SettlementCurrency
  granularity: 'day' | 'hour'
  currencies?: CurrencyCatalog
  fromDay?: string
  toDay?: string
}) {
  const storeByCode = useCurrencyRegistry()
  const catalog = currencies ?? storeByCode
  const [metric, setMetric] = useState<ChartMetric>('spend')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const gradientId = useId().replace(/:/g, '')

  const { points, singleLocalDay } = useMemo(
    () =>
      buildContinuousSeries(
        items,
        granularity,
        currency,
        catalog,
        fromDay,
        toDay
      ),
    [items, granularity, currency, catalog, fromDay, toDay]
  )

  if (items.length === 0) {
    return (
      <div className='space-y-1 py-8 text-center'>
        <p className='text-sm text-[var(--text-muted)]'>
          当前时间范围内暂无调用数据。
        </p>
        {granularity === 'day' && (
          <p className='text-[11px] text-[var(--text-muted)]'>
            {fromDay && toDay
              ? `${fromDay} 至 ${toDay} · 按 UTC 自然日统计`
              : '按 UTC 自然日统计'}
          </p>
        )}
      </div>
    )
  }

  const values = points.map((point) =>
    pointMetric(point, metric, currency, catalog)
  )
  const rawMax = Math.max(...values, 0)
  const yMax = niceAxisMax(rawMax, metric)
  const total = formatChartValue(
    items.reduce(
      (acc, next) => combineUsage(acc, next, currency, catalog),
      emptyChartPoint('')
    ),
    metric,
    currency,
    catalog
  )

  const svgWidth = 1080
  const svgHeight = 224
  const plotLeft = 56
  const plotRight = 20
  const plotTop = 16
  const plotBottom = 192
  const plotWidth = svgWidth - plotLeft - plotRight
  const plotHeight = plotBottom - plotTop

  const maxLabels = granularity === 'hour' && singleLocalDay ? 7 : 8
  const layout = usageBucketLayout(points, maxLabels)
  const coords = points.map((point, index) => {
    const value = values[index] ?? 0
    const ratioY = yMax > 0 ? Math.min(1, value / yMax) : 0
    return {
      point,
      value,
      x: plotLeft + layout[index]!.position * plotWidth,
      y: plotBottom - ratioY * plotHeight,
    }
  })

  const linePath = buildMonotonePath(coords, plotBottom)
  const areaPath =
    coords.length > 0
      ? `${linePath} L ${coords[coords.length - 1]!.x.toFixed(2)} ${plotBottom} L ${coords[0]!.x.toFixed(2)} ${plotBottom} Z`
      : ''

  const yTicks = [0, 0.25, 0.5, 0.75, 1].map((frac) => ({
    value: yMax * frac,
    y: plotBottom - plotHeight * frac,
  }))

  const hovered = hoveredIndex !== null ? coords[hoveredIndex] : null

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='flex flex-wrap items-center gap-2'>
          <div className='text-xs text-[var(--text-muted)]'>
            区间合计（{chartMetricLabels[metric]}）：
            <strong className='font-mono-tabular text-sm text-[var(--text-primary)]'>
              {total}
            </strong>
          </div>
          {granularity === 'day' && (
            <span className='rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]'>
              按 UTC 自然日统计
            </span>
          )}
        </div>
        <div
          className='inline-flex items-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'
          role='group'
          aria-label='图表指标'
        >
          {(['spend', 'requests', 'tokens'] as const).map((item) => (
            <button
              key={item}
              type='button'
              onClick={() => setMetric(item)}
              className={cn(
                'rounded-md border border-transparent px-2.5 py-1 text-xs font-medium transition-colors',
                metric === item
                  ? 'border-[var(--tab-active-border)] bg-[var(--tab-active-bg)] font-semibold text-[var(--tab-active-text)] shadow-xs'
                  : 'text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
              )}
            >
              {chartMetricLabels[item]}
            </button>
          ))}
        </div>
      </div>

      <div
        className='relative w-full overflow-x-auto'
        onMouseLeave={() => setHoveredIndex(null)}
      >
        {hovered && (
          <div
            className='pointer-events-none absolute top-2 z-10 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/95 px-3 py-2 text-xs text-[var(--text-primary)] shadow-[var(--shadow-elevated)] backdrop-blur-xs'
            style={{
              left: `${Math.min(72, Math.max(8, (hovered.x / svgWidth) * 100 - 10))}%`,
            }}
          >
            <div className='flex items-center gap-1.5 font-medium text-[var(--text-primary)]'>
              <span>
                {granularity === 'hour'
                  ? formatDateTime(hovered.point.bucket, true)
                  : hovered.point.bucket}
              </span>
              {granularity === 'day' && (
                <span className='rounded bg-[var(--bg-surface-muted)] px-1 text-[10px] font-normal text-[var(--text-muted)]'>
                  UTC
                </span>
              )}
            </div>
            <div className='font-mono-tabular mt-0.5 text-sm font-semibold text-[var(--chart-series-1)]'>
              {formatChartValue(hovered.point, metric, currency, catalog)}
            </div>
            <div className='mt-1 text-[11px] text-[var(--text-muted)]'>
              请求 {hovered.point.request_count} · 输入{' '}
              {BigInt(hovered.point.input_tokens).toLocaleString('zh-CN')} ·
              输出 {BigInt(hovered.point.output_tokens).toLocaleString('zh-CN')}
              {BigInt(hovered.point.cached_input_tokens) > 0n
                ? ` · 缓存 ${BigInt(hovered.point.cached_input_tokens).toLocaleString('zh-CN')}`
                : ''}
            </div>
          </div>
        )}

        <svg
          viewBox={`0 0 ${svgWidth} ${svgHeight}`}
          className='h-60 w-full min-w-[520px] select-none'
          role='img'
          aria-label={`${chartMetricLabels[metric]}趋势图`}
        >
          <defs>
            <linearGradient
              id={`area-${gradientId}`}
              x1='0'
              y1='0'
              x2='0'
              y2='1'
            >
              <stop offset='0%' stopColor='var(--chart-1)' stopOpacity={0.22} />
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
                stroke={
                  idx === 0 ? 'var(--chart-grid-strong)' : 'var(--chart-grid)'
                }
                strokeDasharray={idx === 0 ? undefined : '3 3'}
                strokeWidth={1}
              />
              <text
                x={plotLeft - 8}
                y={tick.y + 4}
                textAnchor='end'
                fill='var(--chart-axis-text)'
                className='font-mono text-[11px]'
              >
                {formatAxisTick(tick.value, metric)}
              </text>
            </g>
          ))}

          {areaPath && <path d={areaPath} fill={`url(#area-${gradientId})`} />}
          {linePath && (
            <path
              d={linePath}
              fill='none'
              stroke='var(--chart-1)'
              strokeWidth={2.25}
              strokeLinejoin='round'
              strokeLinecap='round'
            />
          )}

          {hovered && (
            <line
              x1={hovered.x}
              x2={hovered.x}
              y1={plotTop}
              y2={plotBottom}
              stroke='var(--chart-1)'
              strokeOpacity={0.4}
              strokeDasharray='3 3'
              strokeWidth={1}
            />
          )}

          {coords.map((item, index) => {
            const isHovered = hoveredIndex === index
            const showDot = isHovered || item.value > 0 || points.length <= 14
            const { left, right, showLabel } = layout[index]!
            return (
              <g key={item.point.bucket}>
                {isHovered && (
                  <circle
                    cx={item.x}
                    cy={item.y}
                    r={7}
                    fill='var(--chart-1)'
                    fillOpacity={0.18}
                  />
                )}
                {showDot && (
                  <circle
                    cx={item.x}
                    cy={item.y}
                    r={isHovered ? 4.5 : item.value > 0 ? 3.5 : 2.25}
                    fill={isHovered ? 'var(--chart-1)' : 'var(--bg-surface)'}
                    stroke='var(--chart-1)'
                    strokeWidth={2}
                  />
                )}
                {showLabel && (
                  <text
                    x={item.x}
                    y={plotBottom + 18}
                    textAnchor={
                      index === 0
                        ? 'start'
                        : index === points.length - 1
                          ? 'end'
                          : 'middle'
                    }
                    fill='var(--chart-axis-text)'
                    className='font-mono text-[11px]'
                  >
                    {shortChartLabel(
                      item.point.bucket,
                      granularity,
                      singleLocalDay
                    )}
                  </text>
                )}
                <rect
                  x={plotLeft + left * plotWidth}
                  y={plotTop}
                  width={(right - left) * plotWidth}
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
    </div>
  )
}
