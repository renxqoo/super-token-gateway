import { useId, useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { parityApi } from '@/api'
import { type AdminTimeseriesPoint } from '@/api/parity'
import { cn } from '@/lib/utils'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'

type Metric = 'requests' | 'tokens' | 'revenue'

const metricLabels: Record<Metric, string> = {
  requests: '请求数',
  tokens: 'Token 用量',
  revenue: '账单金额',
}

function metricValue(point: AdminTimeseriesPoint, metric: Metric): number {
  if (metric === 'requests') return point.request_count
  if (metric === 'tokens')
    return (
      point.input_tokens +
      point.output_tokens +
      point.cached_input_tokens +
      point.reasoning_tokens
    )
  const parsed = Number(point.customer_decimal)
  return Number.isFinite(parsed) ? parsed : 0
}

function formatMetric(value: number, metric: Metric, currency?: string) {
  if (metric === 'revenue') {
    const text =
      value === 0 ? '0' : value >= 1 ? value.toFixed(4) : value.toPrecision(4)
    return currency ? `${text} ${currency}` : text
  }
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
}

function formatAxisTick(value: number, metric: Metric) {
  if (value === 0) return '0'
  if (metric === 'revenue') {
    if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
    if (value >= 10) return value.toFixed(1)
    if (value >= 1) return value.toFixed(2)
    return Number(value.toPrecision(2)).toString()
  }
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
}

function niceAxisMax(rawMax: number, metric: Metric) {
  if (rawMax <= 0) return metric === 'revenue' ? 1 : 4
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

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function formatLocalDay(dt: Date) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
}

function formatLocalHourKey(dt: Date) {
  return `${formatLocalDay(dt)} ${pad2(dt.getHours())}:00`
}

function emptyAdminPoint(
  bucket: string,
  currency: string
): AdminTimeseriesPoint {
  return {
    bucket,
    currency,
    request_count: 0,
    input_tokens: 0,
    output_tokens: 0,
    cached_input_tokens: 0,
    reasoning_tokens: 0,
    customer_atoms: '0',
    customer_decimal: '0',
  }
}

function buildContinuousAdminSeries(
  items: AdminTimeseriesPoint[],
  granularity: 'day' | 'hour',
  fallbackCurrency: string
): { points: AdminTimeseriesPoint[]; singleLocalDay: boolean } {
  if (items.length === 0) return { points: [], singleLocalDay: false }

  if (granularity === 'hour') {
    const byHour = new Map<string, AdminTimeseriesPoint>()
    let minMs = Infinity
    let maxMs = -Infinity
    for (const item of items) {
      const parsed = new Date(item.bucket)
      if (Number.isNaN(parsed.getTime())) continue
      parsed.setMinutes(0, 0, 0)
      const ms = parsed.getTime()
      if (ms < minMs) minMs = ms
      if (ms > maxMs) maxMs = ms
      const key = formatLocalHourKey(parsed)
      const existing = byHour.get(key)
      if (!existing) {
        byHour.set(key, { ...item, bucket: key })
      } else {
        existing.request_count += item.request_count
        existing.input_tokens += item.input_tokens
        existing.output_tokens += item.output_tokens
        existing.cached_input_tokens += item.cached_input_tokens
        existing.reasoning_tokens += item.reasoning_tokens
        if (existing.currency === item.currency) {
          existing.customer_decimal = String(
            (Number(existing.customer_decimal) || 0) +
              (Number(item.customer_decimal) || 0)
          )
        }
      }
    }
    if (!Number.isFinite(minMs)) return { points: items, singleLocalDay: false }
    const start = new Date(minMs)
    start.setHours(0, 0, 0, 0)
    const end = new Date(maxMs)
    const sameDay = formatLocalDay(start) === formatLocalDay(end)
    if (sameDay) {
      end.setHours(23, 0, 0, 0)
    }
    const spanHours = Math.min(
      168,
      Math.max(1, Math.round((end.getTime() - start.getTime()) / 3_600_000))
    )
    const actualStartMs =
      end.getTime() - spanHours * 3_600_000 < start.getTime()
        ? start.getTime()
        : end.getTime() - spanHours * 3_600_000
    const points: AdminTimeseriesPoint[] = []
    for (let i = 0; i <= spanHours; i++) {
      const key = formatLocalHourKey(new Date(actualStartMs + i * 3_600_000))
      points.push(byHour.get(key) ?? emptyAdminPoint(key, fallbackCurrency))
    }
    return { points, singleLocalDay: sameDay }
  }

  const byDay = new Map<string, AdminTimeseriesPoint>()
  let minDayMs = Infinity
  let maxDayMs = -Infinity
  for (const item of items) {
    const dayStr = item.bucket.slice(0, 10)
    const dt = new Date(`${dayStr}T00:00:00Z`)
    if (Number.isNaN(dt.getTime())) continue
    const ms = dt.getTime()
    if (ms < minDayMs) minDayMs = ms
    if (ms > maxDayMs) maxDayMs = ms
    const existing = byDay.get(dayStr)
    if (!existing) {
      byDay.set(dayStr, { ...item, bucket: dayStr })
    } else {
      existing.request_count += item.request_count
      existing.input_tokens += item.input_tokens
      existing.output_tokens += item.output_tokens
      existing.cached_input_tokens += item.cached_input_tokens
      existing.reasoning_tokens += item.reasoning_tokens
      if (existing.currency === item.currency) {
        existing.customer_decimal = String(
          (Number(existing.customer_decimal) || 0) +
            (Number(item.customer_decimal) || 0)
        )
      }
    }
  }
  if (!Number.isFinite(minDayMs))
    return { points: items, singleLocalDay: false }
  const startMs = Math.min(minDayMs, maxDayMs - 6 * 86_400_000)
  const totalDays = Math.min(90, Math.round((maxDayMs - startMs) / 86_400_000))
  const clampedStartMs = maxDayMs - totalDays * 86_400_000
  const points: AdminTimeseriesPoint[] = []
  for (let i = 0; i <= totalDays; i++) {
    const key = new Date(clampedStartMs + i * 86_400_000)
      .toISOString()
      .slice(0, 10)
    points.push(byDay.get(key) ?? emptyAdminPoint(key, fallbackCurrency))
  }
  return { points, singleLocalDay: false }
}

function shortBucket(
  bucket: string,
  granularity: 'day' | 'hour',
  singleLocalDay: boolean
) {
  if (granularity === 'day') return bucket.slice(5, 10)
  return singleLocalDay ? bucket.slice(11, 16) : bucket.slice(5, 16)
}

export function OverviewTimeseries({
  currency,
  billingAccountId,
  from,
  to,
}: {
  currency?: string
  billingAccountId?: string
  from?: string
  to?: string
}) {
  const [granularity, setGranularity] = useState<'hour' | 'day'>('hour')
  const [metric, setMetric] = useState<Metric>('requests')
  const [selectedCurrency, setSelectedCurrency] = useState<string>('')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const gradientId = useId().replace(/:/g, '')

  const queryParams = useMemo(() => {
    const normalizedFrom =
      granularity === 'day' && from ? from.slice(0, 10) : from
    const normalizedTo = granularity === 'day' && to ? to.slice(0, 10) : to
    return {
      granularity,
      currency: currency?.trim().toUpperCase() || undefined,
      billing_account_id: billingAccountId || undefined,
      from: normalizedFrom,
      to: normalizedTo,
    }
  }, [granularity, currency, billingAccountId, from, to])

  const query = useQuery({
    queryKey: ['analytics-timeseries', queryParams],
    queryFn: () => parityApi.getAnalyticsTimeseries(queryParams),
  })

  return (
    <SectionCard
      title='用量与营收趋势'
      description='按时间聚合请求数、Token（含缓存与推理）及客户账单金额，纵轴从 0 起步。'
      actions={
        <div className='flex flex-wrap gap-2'>
          <div
            className='inline-flex items-center rounded-lg bg-muted p-0.5'
            role='group'
            aria-label='时间粒度'
          >
            {(['hour', 'day'] as const).map((item) => (
              <button
                key={item}
                type='button'
                onClick={() => {
                  setGranularity(item)
                  setHoveredIndex(null)
                }}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs font-medium transition-colors',
                  granularity === item
                    ? 'bg-background text-foreground shadow-xs'
                    : 'text-muted-foreground hover:text-foreground'
                )}
              >
                {item === 'hour' ? '按小时' : '按天'}
              </button>
            ))}
          </div>
          <div
            className='inline-flex items-center rounded-lg bg-muted p-0.5'
            role='group'
            aria-label='趋势指标'
          >
            {(['requests', 'tokens', 'revenue'] as const).map((item) => (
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
                {metricLabels[item]}
              </button>
            ))}
          </div>
        </div>
      }
    >
      <QueryContent query={query}>
        {({ items }) => {
          if (items.length === 0) {
            return (
              <p className='text-sm text-muted-foreground'>
                所选范围内暂无趋势数据。
              </p>
            )
          }
          const currencies = Array.from(
            new Set(items.map((item) => item.currency))
          )
          const activeCurrency =
            metric === 'revenue' && currencies.length > 1
              ? currencies.includes(selectedCurrency)
                ? selectedCurrency
                : currencies[0]
              : currencies.length === 1
                ? currencies[0]
                : undefined
          const visibleItems =
            metric === 'revenue' && activeCurrency
              ? items.filter((item) => item.currency === activeCurrency)
              : items
          const { points: series, singleLocalDay } = buildContinuousAdminSeries(
            visibleItems,
            granularity,
            activeCurrency ?? currencies[0] ?? 'USD'
          )
          const values = series.map((point) => metricValue(point, metric))
          const rawMax = Math.max(...values, 0)
          const yMax = niceAxisMax(rawMax, metric)
          const total = values.reduce((acc, value) => acc + value, 0)

          const svgWidth = 1080
          const svgHeight = 224
          const plotLeft = 56
          const plotRight = 20
          const plotTop = 16
          const plotBottom = 192
          const plotWidth = svgWidth - plotLeft - plotRight
          const plotHeight = plotBottom - plotTop

          const coords = series.map((point, index) => {
            const value = values[index] ?? 0
            const ratioX = series.length > 1 ? index / (series.length - 1) : 0.5
            const ratioY = yMax > 0 ? Math.min(1, value / yMax) : 0
            return {
              point,
              value,
              x: plotLeft + ratioX * plotWidth,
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

          const maxLabels = granularity === 'hour' && singleLocalDay ? 7 : 8
          const labelStep = Math.max(
            1,
            Math.ceil((series.length - 1) / (maxLabels - 1))
          )
          const hovered = hoveredIndex !== null ? coords[hoveredIndex] : null
          const slotWidth =
            series.length > 1 ? plotWidth / (series.length - 1) : plotWidth

          return (
            <div className='space-y-3'>
              <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span>
                    区间合计（{metricLabels[metric]}）：
                    <strong className='font-mono text-sm text-foreground'>
                      {formatMetric(total, metric, activeCurrency)}
                    </strong>
                  </span>
                  {metric === 'revenue' && currencies.length > 1 && (
                    <div
                      className='inline-flex items-center rounded-md bg-muted p-0.5'
                      role='group'
                      aria-label='币种切换'
                    >
                      {currencies.map((code) => (
                        <button
                          key={code}
                          type='button'
                          onClick={() => setSelectedCurrency(code)}
                          className={cn(
                            'rounded px-2 py-0.5 text-xs font-medium transition-colors',
                            activeCurrency === code
                              ? 'bg-background text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground'
                          )}
                        >
                          {code}
                        </button>
                      ))}
                    </div>
                  )}
                </div>
                <span>共 {series.length} 个时间点</span>
              </div>

              <div
                className='relative w-full overflow-x-auto'
                onMouseLeave={() => setHoveredIndex(null)}
              >
                {hovered && (
                  <div
                    className='pointer-events-none absolute top-2 z-10 rounded-lg border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-md backdrop-blur-xs'
                    style={{
                      left: `${Math.min(72, Math.max(8, (hovered.x / svgWidth) * 100 - 10))}%`,
                    }}
                  >
                    <div className='font-medium text-foreground'>
                      {hovered.point.bucket}
                    </div>
                    <div className='mt-0.5 font-mono text-sm font-semibold text-chart-1'>
                      {formatMetric(hovered.value, metric, activeCurrency)}
                    </div>
                    <div className='mt-1 text-[11px] text-muted-foreground'>
                      请求 {hovered.point.request_count} · 输入{' '}
                      {hovered.point.input_tokens.toLocaleString('zh-CN')} ·
                      输出 {hovered.point.output_tokens.toLocaleString('zh-CN')}
                      {hovered.point.cached_input_tokens > 0
                        ? ` · 缓存 ${hovered.point.cached_input_tokens.toLocaleString('zh-CN')}`
                        : ''}
                    </div>
                  </div>
                )}

                <svg
                  viewBox={`0 0 ${svgWidth} ${svgHeight}`}
                  className='h-60 w-full min-w-[520px] select-none'
                  role='img'
                  aria-label={`${metricLabels[metric]}趋势图`}
                >
                  <defs>
                    <linearGradient
                      id={`admin-area-${gradientId}`}
                      x1='0'
                      y1='0'
                      x2='0'
                      y2='1'
                    >
                      <stop
                        offset='0%'
                        stopColor='var(--chart-1)'
                        stopOpacity={0.22}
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
                        className={
                          idx === 0 ? 'stroke-border' : 'stroke-border/60'
                        }
                        strokeDasharray={idx === 0 ? undefined : '3 3'}
                        strokeWidth={1}
                      />
                      <text
                        x={plotLeft - 8}
                        y={tick.y + 4}
                        textAnchor='end'
                        className='fill-muted-foreground font-mono text-[11px]'
                      >
                        {formatAxisTick(tick.value, metric)}
                      </text>
                    </g>
                  ))}

                  {areaPath && (
                    <path
                      d={areaPath}
                      fill={`url(#admin-area-${gradientId})`}
                    />
                  )}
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
                    const showDot =
                      isHovered || item.value > 0 || series.length <= 14
                    const showXLabel =
                      index === 0 ||
                      index === series.length - 1 ||
                      (index % labelStep === 0 &&
                        series.length - 1 - index >= Math.ceil(labelStep / 2))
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
                            fill={
                              isHovered ? 'var(--chart-1)' : 'var(--background)'
                            }
                            stroke='var(--chart-1)'
                            strokeWidth={2}
                          />
                        )}
                        {showXLabel && (
                          <text
                            x={item.x}
                            y={plotBottom + 18}
                            textAnchor={
                              index === 0
                                ? 'start'
                                : index === series.length - 1
                                  ? 'end'
                                  : 'middle'
                            }
                            className='fill-muted-foreground font-mono text-[11px]'
                          >
                            {shortBucket(
                              item.point.bucket,
                              granularity,
                              singleLocalDay
                            )}
                          </text>
                        )}
                        <rect
                          x={Math.max(plotLeft, item.x - slotWidth / 2)}
                          y={plotTop}
                          width={slotWidth}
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
        }}
      </QueryContent>
    </SectionCard>
  )
}
