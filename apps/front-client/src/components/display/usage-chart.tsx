import { useId, useMemo, useState } from 'react'
import {
  dailyUsageBuckets,
  hourlyUsageBuckets,
  sumUsageTokenCounts,
  totalUsageTokens,
  usageBucketLayout,
  type SettlementCurrency,
} from '@gateway/kernel'
import { type UsageChartPoint } from '@/api/billing'
import { useCurrencyStore } from '@/stores/currency-store'
import { formatDateTime } from '@/lib/datetime'
import {
  atomsToDecimal,
  formatCurrencyAtoms,
  type CurrencyCatalog,
} from '@/lib/money'
import { cn } from '@/lib/utils'

type ChartMetric = 'spend' | 'requests' | 'tokens'

const DAY_MS = 86_400_000

const labels: Record<ChartMetric, string> = {
  spend: '消费金额',
  requests: '请求数',
  tokens: 'Token 用量',
}

function pointMetric(
  point: UsageChartPoint,
  metric: ChartMetric,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
) {
  if (metric === 'requests') return point.request_count
  if (metric === 'tokens') return Number(totalUsageTokens(point))
  const value = Number(atomsToDecimal(point.customer_atoms, currency, catalog))
  return Number.isFinite(value) ? value : 0
}

function formatValue(
  point: UsageChartPoint,
  metric: ChartMetric,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
) {
  if (metric === 'spend') {
    return formatCurrencyAtoms(point.customer_atoms, currency, {
      minDecimals: 0,
      catalog,
    })
  }
  if (metric === 'tokens') {
    return totalUsageTokens(point).toLocaleString('zh-CN')
  }
  return point.request_count.toLocaleString('zh-CN')
}

function combineUsage(
  left: UsageChartPoint,
  right: UsageChartPoint,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
): UsageChartPoint {
  const customer_atoms = (
    BigInt(left.customer_atoms) + BigInt(right.customer_atoms)
  ).toString()
  return {
    ...left,
    ...sumUsageTokenCounts(left, right),
    customer_atoms,
    customer_decimal: atomsToDecimal(customer_atoms, currency, catalog),
    request_count: left.request_count + right.request_count,
  }
}

function formatAxisTick(value: number, metric: ChartMetric) {
  if (value === 0) return '0'
  if (metric === 'spend') {
    if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
    if (value >= 10) return value.toFixed(1)
    if (value >= 1) return value.toFixed(2)
    return Number(value.toPrecision(2)).toString()
  }
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

function niceAxisMax(rawMax: number, metric: ChartMetric) {
  if (rawMax <= 0) return metric === 'spend' ? 1 : 4
  const exp = Math.floor(Math.log10(rawMax))
  const mag = 10 ** exp
  const norm = rawMax / mag
  const step =
    norm <= 1
      ? 1
      : norm <= 1.2
        ? 1.2
        : norm <= 2
          ? 2
          : norm <= 4
            ? 4
            : norm <= 8
              ? 8
              : 10
  return step * mag
}

function buildMonotonePath(
  coords: Array<{ x: number; y: number }>,
  yFloor: number
) {
  if (coords.length === 0) return ''
  if (coords.length === 1)
    return `M ${coords[0]!.x.toFixed(2)} ${coords[0]!.y.toFixed(2)}`
  const n = coords.length
  const dx: number[] = []
  const dy: number[] = []
  const slopes: number[] = []
  for (let i = 0; i < n - 1; i++) {
    const dxi = coords[i + 1]!.x - coords[i]!.x
    const dyi = coords[i + 1]!.y - coords[i]!.y
    dx.push(dxi)
    dy.push(dyi)
    slopes.push(dxi === 0 ? 0 : dyi / dxi)
  }
  const tangents = new Array<number>(n).fill(0)
  tangents[0] = slopes[0] ?? 0
  tangents[n - 1] = slopes[n - 2] ?? 0
  for (let i = 1; i < n - 1; i++) {
    const prev = slopes[i - 1]!
    const next = slopes[i]!
    if (prev * next <= 0) {
      tangents[i] = 0
    } else {
      tangents[i] = (prev + next) / 2
    }
  }
  for (let i = 0; i < n - 1; i++) {
    const m = slopes[i]!
    if (m === 0) {
      tangents[i] = 0
      tangents[i + 1] = 0
    } else {
      const a = tangents[i]! / m
      const b = tangents[i + 1]! / m
      const h = Math.hypot(a, b)
      if (h > 3) {
        const scale = 3 / h
        tangents[i] = scale * a * m
        tangents[i + 1] = scale * b * m
      }
    }
  }
  let d = `M ${coords[0]!.x.toFixed(2)} ${coords[0]!.y.toFixed(2)}`
  for (let i = 0; i < n - 1; i++) {
    const p0 = coords[i]!
    const p1 = coords[i + 1]!
    const step = dx[i]! / 3
    const cp1y = Math.min(yFloor, p0.y + tangents[i]! * step)
    const cp2y = Math.min(yFloor, p1.y - tangents[i + 1]! * step)
    d += ` C ${(p0.x + step).toFixed(2)} ${cp1y.toFixed(2)}, ${(p1.x - step).toFixed(2)} ${cp2y.toFixed(2)}, ${p1.x.toFixed(2)} ${p1.y.toFixed(2)}`
  }
  return d
}

function emptyPoint(bucket: string): UsageChartPoint {
  return {
    bucket,
    request_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    reasoning_tokens: 0,
    customer_atoms: '0',
    customer_decimal: '0',
  }
}

function buildRangeDailySeries(
  items: UsageChartPoint[],
  fromDay: string,
  toDay: string,
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog
): UsageChartPoint[] {
  const byDay = new Map<number, UsageChartPoint>()
  let earliest = Date.parse(`${fromDay.slice(0, 10)}T00:00:00Z`)
  let latest = Date.parse(`${toDay.slice(0, 10)}T00:00:00Z`)
  for (const item of items) {
    const ts = Date.parse(`${item.bucket.slice(0, 10)}T00:00:00Z`)
    if (!Number.isFinite(ts)) continue
    const dayKey = new Date(ts).toISOString().slice(0, 10)
    const existing = byDay.get(ts)
    byDay.set(
      ts,
      existing
        ? combineUsage(existing, item, currency, catalog)
        : { ...item, bucket: dayKey }
    )
    if (!Number.isFinite(earliest) || ts < earliest) earliest = ts
    if (!Number.isFinite(latest) || ts > latest) latest = ts
  }
  if (
    !Number.isFinite(earliest) ||
    !Number.isFinite(latest) ||
    latest < earliest
  ) {
    return items
  }
  const spanDays = Math.round((latest - earliest) / DAY_MS)
  if (spanDays <= 180) {
    for (let ts = earliest; ts <= latest; ts += DAY_MS) {
      if (!byDay.has(ts)) {
        byDay.set(ts, emptyPoint(new Date(ts).toISOString().slice(0, 10)))
      }
    }
  } else {
    const steps = 90
    for (let i = 0; i <= steps; i++) {
      const ts = earliest + Math.round((i * spanDays) / steps) * DAY_MS
      if (!byDay.has(ts)) {
        byDay.set(ts, emptyPoint(new Date(ts).toISOString().slice(0, 10)))
      }
    }
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => left - right)
    .map(([, point]) => point)
}

function buildContinuousSeries(
  items: UsageChartPoint[],
  granularity: 'day' | 'hour',
  currency: SettlementCurrency,
  catalog?: CurrencyCatalog,
  fromDay?: string,
  toDay?: string
): { points: UsageChartPoint[]; singleLocalDay: boolean } {
  if (granularity === 'day' && fromDay && toDay) {
    return {
      points: buildRangeDailySeries(items, fromDay, toDay, currency, catalog),
      singleLocalDay: false,
    }
  }
  const { buckets, singleLocalDay } =
    granularity === 'hour'
      ? hourlyUsageBuckets(items)
      : { buckets: dailyUsageBuckets(items), singleLocalDay: false }
  if (buckets.length === 0) return { points: items, singleLocalDay }
  const points = buckets.map(({ bucket, entries }) => {
    const first = entries[0]
    if (!first) return emptyPoint(bucket)
    return entries
      .slice(1)
      .reduce((acc, next) => combineUsage(acc, next, currency, catalog), {
        ...first,
        bucket,
      })
  })
  return { points, singleLocalDay }
}

function shortLabel(
  bucket: string,
  granularity: 'day' | 'hour',
  singleLocalDay: boolean
) {
  if (granularity === 'day') return bucket.slice(5, 10)
  const local = formatDateTime(bucket)
  return singleLocalDay ? local.slice(11, 16) : local.slice(5, 16)
}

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
  const storeByCode = useCurrencyStore((state) => state.byCode)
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
  const total = formatValue(
    items.reduce(
      (acc, next) => combineUsage(acc, next, currency, catalog),
      emptyPoint('')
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
            区间合计（{labels[metric]}）：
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
              {labels[item]}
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
              {formatValue(hovered.point, metric, currency, catalog)}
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
          aria-label={`${labels[metric]}趋势图`}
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
                    {shortLabel(item.point.bucket, granularity, singleLocalDay)}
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
