import { useId, useMemo, useState } from 'react'
import { type UsageTimeseriesPoint } from '@/api/billing'
import { cn } from '@/lib/utils'

type ChartMetric = 'spend' | 'requests' | 'tokens'

const labels: Record<ChartMetric, string> = {
  spend: '消费金额',
  requests: '请求数',
  tokens: 'Token 用量',
}

function pointMetric(point: UsageTimeseriesPoint, metric: ChartMetric) {
  if (metric === 'requests') return point.request_count
  if (metric === 'tokens') {
    return (
      point.input_tokens +
      point.output_tokens +
      point.cached_input_tokens +
      point.reasoning_tokens
    )
  }
  const value = Number(point.customer_decimal)
  return Number.isFinite(value) ? value : 0
}

function formatVal(value: number, metric: ChartMetric, currency: string) {
  if (metric === 'spend') {
    const formatted =
      value === 0 ? '0' : value >= 1 ? value.toFixed(4) : value.toPrecision(4)
    return `${formatted} ${currency}`
  }
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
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

function pad2(n: number) {
  return String(n).padStart(2, '0')
}

function formatLocalDay(dt: Date) {
  return `${dt.getFullYear()}-${pad2(dt.getMonth() + 1)}-${pad2(dt.getDate())}`
}

function formatLocalHourKey(dt: Date) {
  return `${formatLocalDay(dt)} ${pad2(dt.getHours())}:00`
}

function emptyPoint(bucket: string): UsageTimeseriesPoint {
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

function buildContinuousSeries(
  items: UsageTimeseriesPoint[],
  granularity: 'day' | 'hour'
): { points: UsageTimeseriesPoint[]; singleLocalDay: boolean } {
  if (items.length === 0) return { points: [], singleLocalDay: false }

  if (granularity === 'hour') {
    const byHour = new Map<string, UsageTimeseriesPoint>()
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
      const prev = byHour.get(key)
      if (!prev) {
        byHour.set(key, { ...item, bucket: key })
      } else {
        prev.request_count += item.request_count
        prev.input_tokens += item.input_tokens
        prev.output_tokens += item.output_tokens
        prev.cached_input_tokens += item.cached_input_tokens
        prev.reasoning_tokens += item.reasoning_tokens
        prev.customer_decimal = String(
          (Number(prev.customer_decimal) || 0) +
            (Number(item.customer_decimal) || 0)
        )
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
    const maxHours = 168
    const spanHours = Math.min(
      maxHours,
      Math.max(1, Math.round((end.getTime() - start.getTime()) / 3_600_000))
    )
    const actualStartMs =
      end.getTime() - spanHours * 3_600_000 < start.getTime()
        ? start.getTime()
        : end.getTime() - spanHours * 3_600_000
    const points: UsageTimeseriesPoint[] = []
    for (let i = 0; i <= spanHours; i++) {
      const dt = new Date(actualStartMs + i * 3_600_000)
      const key = formatLocalHourKey(dt)
      points.push(byHour.get(key) ?? emptyPoint(key))
    }
    return { points, singleLocalDay: sameDay }
  }

  const byDay = new Map<string, UsageTimeseriesPoint>()
  let minDayMs = Infinity
  let maxDayMs = -Infinity
  for (const item of items) {
    const dayStr = item.bucket.slice(0, 10)
    const dt = new Date(`${dayStr}T00:00:00Z`)
    if (Number.isNaN(dt.getTime())) continue
    const ms = dt.getTime()
    if (ms < minDayMs) minDayMs = ms
    if (ms > maxDayMs) maxDayMs = ms
    const prev = byDay.get(dayStr)
    if (!prev) {
      byDay.set(dayStr, { ...item, bucket: dayStr })
    } else {
      prev.request_count += item.request_count
      prev.input_tokens += item.input_tokens
      prev.output_tokens += item.output_tokens
      prev.cached_input_tokens += item.cached_input_tokens
      prev.reasoning_tokens += item.reasoning_tokens
      prev.customer_decimal = String(
        (Number(prev.customer_decimal) || 0) +
          (Number(item.customer_decimal) || 0)
      )
    }
  }
  if (!Number.isFinite(minDayMs))
    return { points: items, singleLocalDay: false }
  const minWindowStart = maxDayMs - 6 * 86_400_000
  const startMs = Math.min(minDayMs, minWindowStart)
  const totalDays = Math.min(90, Math.round((maxDayMs - startMs) / 86_400_000))
  const clampedStartMs = maxDayMs - totalDays * 86_400_000
  const points: UsageTimeseriesPoint[] = []
  for (let i = 0; i <= totalDays; i++) {
    const key = new Date(clampedStartMs + i * 86_400_000)
      .toISOString()
      .slice(0, 10)
    points.push(byDay.get(key) ?? emptyPoint(key))
  }
  return { points, singleLocalDay: false }
}

function shortLabel(
  bucket: string,
  granularity: 'day' | 'hour',
  singleLocalDay: boolean
) {
  if (granularity === 'day') return bucket.slice(5, 10)
  return singleLocalDay ? bucket.slice(11, 16) : bucket.slice(5, 16)
}

export function UsageChart({
  items,
  currency,
  granularity,
}: {
  items: UsageTimeseriesPoint[]
  currency: string
  granularity: 'day' | 'hour'
}) {
  const [metric, setMetric] = useState<ChartMetric>('spend')
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null)
  const gradientId = useId().replace(/:/g, '')

  const { points, singleLocalDay } = useMemo(
    () => buildContinuousSeries(items, granularity),
    [items, granularity]
  )

  if (items.length === 0) {
    return (
      <p className='py-8 text-center text-sm text-muted-foreground'>
        当前时间范围内暂无调用数据。
      </p>
    )
  }

  const values = points.map((point) => pointMetric(point, metric))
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

  const coords = points.map((point, index) => {
    const value = values[index] ?? 0
    const ratioX = points.length > 1 ? index / (points.length - 1) : 0.5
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
    Math.ceil((points.length - 1) / (maxLabels - 1))
  )
  const hovered = hoveredIndex !== null ? coords[hoveredIndex] : null
  const slotWidth =
    points.length > 1 ? plotWidth / (points.length - 1) : plotWidth

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='text-xs text-muted-foreground'>
          区间合计（{labels[metric]}）：
          <strong className='font-mono text-sm text-foreground'>
            {formatVal(total, metric, currency)}
          </strong>
        </div>
        <div
          className='inline-flex items-center rounded-lg bg-muted p-0.5'
          role='group'
          aria-label='图表指标'
        >
          {(['spend', 'requests', 'tokens'] as const).map((item) => (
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
            className='pointer-events-none absolute top-2 z-10 rounded-lg border bg-popover/95 px-3 py-2 text-xs text-popover-foreground shadow-md backdrop-blur-xs'
            style={{
              left: `${Math.min(72, Math.max(8, (hovered.x / svgWidth) * 100 - 10))}%`,
            }}
          >
            <div className='font-medium text-foreground'>
              {hovered.point.bucket}
            </div>
            <div className='mt-0.5 font-mono text-sm font-semibold text-chart-1'>
              {formatVal(hovered.value, metric, currency)}
            </div>
            <div className='mt-1 text-[11px] text-muted-foreground'>
              请求 {hovered.point.request_count} · 输入{' '}
              {hovered.point.input_tokens.toLocaleString('zh-CN')} · 输出{' '}
              {hovered.point.output_tokens.toLocaleString('zh-CN')}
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
                className={idx === 0 ? 'stroke-border' : 'stroke-border/60'}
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
            const showXLabel =
              index === 0 ||
              index === points.length - 1 ||
              (index % labelStep === 0 &&
                points.length - 1 - index >= Math.ceil(labelStep / 2))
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
                    fill={isHovered ? 'var(--chart-1)' : 'var(--background)'}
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
                        : index === points.length - 1
                          ? 'end'
                          : 'middle'
                    }
                    className='fill-muted-foreground font-mono text-[11px]'
                  >
                    {shortLabel(item.point.bucket, granularity, singleLocalDay)}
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
}
