import { useMemo, useState } from 'react'
import { buildMonotonePath } from '@gateway/console-ui/display/svg-path'
import {
  atomsToDecimal,
  currencySymbolFor,
  type CurrencyRegistry,
} from '@gateway/console-ui/lib/money'
import { cn } from '@gateway/console-ui/lib/utils'
import { type AnalyticsTimeseriesPoint } from '@/api/ops'

type BucketPoint = {
  label: string
  fullDate: string
  revenue: number
  cost: number
  margin: number
  marginPct: number
}

function aggregateByWeek(points: readonly BucketPoint[]): BucketPoint[] {
  const buckets: BucketPoint[] = []
  for (let i = 0; i < points.length; i += 7) {
    const slice = points.slice(i, i + 7)
    const rev = slice.reduce((sum, p) => sum + p.revenue, 0)
    const cost = slice.reduce((sum, p) => sum + p.cost, 0)
    const margin = slice.reduce((sum, p) => sum + p.margin, 0)
    const first = slice[0]!
    const last = slice[slice.length - 1]!
    buckets.push({
      label: first.label,
      fullDate:
        first.fullDate === last.fullDate
          ? first.fullDate
          : `${first.fullDate} ~ ${last.fullDate.slice(5)}`,
      revenue: rev,
      cost,
      margin,
      marginPct: rev > 0 ? (margin / rev) * 100 : 0,
    })
  }
  return buckets
}

function formatAxisMoney(value: number, symbol: string): string {
  const abs = Math.abs(value)
  if (abs === 0) return `${symbol}0`
  if (abs >= 1_000_000) return `${symbol}${(value / 1_000_000).toFixed(1)}M`
  if (abs >= 1_000) return `${symbol}${(value / 1_000).toFixed(1)}k`
  if (abs >= 10) return `${symbol}${value.toFixed(0)}`
  if (abs >= 0.1) return `${symbol}${value.toFixed(2)}`
  if (abs >= 0.001) return `${symbol}${value.toFixed(4)}`
  return `${symbol}${value.toFixed(6)}`
}

function formatTooltipMoney(value: number, symbol: string): string {
  const abs = Math.abs(value)
  const sign = value < 0 ? '-' : ''
  if (abs === 0) return `${symbol}0.00`
  if (abs >= 1) return `${sign}${symbol}${abs.toFixed(2)}`
  if (abs >= 0.01) return `${sign}${symbol}${abs.toFixed(4)}`
  return `${sign}${symbol}${abs.toFixed(6)}`
}

type OverviewComboChartProps = {
  timeseries: readonly AnalyticsTimeseriesPoint[]
  reportingCurrency: string
  registry: CurrencyRegistry
}

export function OverviewComboChart({
  timeseries,
  reportingCurrency,
  registry,
}: OverviewComboChartProps) {
  const [granularity, setGranularity] = useState<'day' | 'week'>('day')
  const [hoverIdx, setHoverIdx] = useState<number | null>(null)
  const symbol = currencySymbolFor(reportingCurrency, registry)

  const dailyPoints = useMemo<BucketPoint[]>(
    () =>
      timeseries.map((point) => {
        const revenue = Number(
          atomsToDecimal(point.net_revenue_reporting_atoms, reportingCurrency, {
            registry,
          })
        )
        const cost = Number(
          atomsToDecimal(
            point.supplier_cost_reporting_atoms,
            reportingCurrency,
            { registry }
          )
        )
        const margin = Number(
          atomsToDecimal(
            point.gross_margin_reporting_atoms,
            reportingCurrency,
            {
              registry,
            }
          )
        )
        return {
          label: point.day.slice(5),
          fullDate: point.day,
          revenue: Number.isFinite(revenue) ? revenue : 0,
          cost: Number.isFinite(cost) ? cost : 0,
          margin: Number.isFinite(margin) ? margin : 0,
          marginPct: revenue > 0 ? (margin / revenue) * 100 : 0,
        }
      }),
    [timeseries, reportingCurrency, registry]
  )

  const points = useMemo(
    () => (granularity === 'week' ? aggregateByWeek(dailyPoints) : dailyPoints),
    [dailyPoints, granularity]
  )

  const activeIdx =
    hoverIdx !== null && hoverIdx < points.length
      ? hoverIdx
      : points.length > 0
        ? points.length - 1
        : null

  const maxMoney = useMemo(() => {
    const peak = points.reduce((max, p) => Math.max(max, p.revenue, p.cost), 0)
    return peak > 0 ? peak * 1.18 : 10
  }, [points])

  const maxPct = useMemo(() => {
    const peak = points.reduce(
      (max, p) => Math.max(max, Math.max(0, p.marginPct)),
      45
    )
    return Math.min(100, Math.ceil(peak / 15) * 15)
  }, [points])

  const xStart = 54
  const xEnd = 648
  const yTop = 28
  const yBottom = 248
  const chartW = xEnd - xStart
  const chartH = yBottom - yTop

  const coords = useMemo(() => {
    if (points.length === 0) return []
    return points.map((p, idx) => {
      const x =
        points.length === 1
          ? xStart + chartW / 2
          : xStart + (idx / (points.length - 1)) * chartW
      const revY = yBottom - (Math.max(0, p.revenue) / maxMoney) * chartH
      const costY = yBottom - (Math.max(0, p.cost) / maxMoney) * chartH
      const clampedPct = Math.max(0, Math.min(maxPct, p.marginPct))
      const pctY = yBottom - (clampedPct / maxPct) * chartH
      return { x, revY, costY, pctY, point: p }
    })
  }, [points, maxMoney, maxPct, chartW, chartH])

  const barWidth =
    points.length > 0
      ? Math.max(8, Math.min(20, (chartW / Math.max(points.length, 4)) * 0.45))
      : 16

  const revLine = buildMonotonePath(
    coords.map((c) => ({ x: c.x, y: c.revY })),
    { minY: yTop, maxY: yBottom }
  )
  const revArea =
    coords.length >= 2
      ? `${revLine} L${coords[coords.length - 1]!.x.toFixed(1)} ${yBottom} L${coords[0]!.x.toFixed(1)} ${yBottom} Z`
      : ''
  const pctLine = buildMonotonePath(
    coords.map((c) => ({ x: c.x, y: c.pctY })),
    { minY: yTop, maxY: yBottom }
  )

  const active = activeIdx !== null ? coords[activeIdx] : undefined
  const labelStride = Math.max(1, Math.ceil(coords.length / 8))

  const tooltipLine1 = active
    ? `净营收 ${formatTooltipMoney(active.point.revenue, symbol)} · 成本 ${formatTooltipMoney(active.point.cost, symbol)}`
    : ''
  const tooltipLine2 = active
    ? `毛利 ${active.point.margin >= 0 ? '+' : ''}${formatTooltipMoney(active.point.margin, symbol)} (${active.point.marginPct.toFixed(1)}%)`
    : ''
  const tooltipW = Math.min(
    360,
    Math.max(
      252,
      Math.ceil(Math.max(tooltipLine1.length, tooltipLine2.length) * 7.6 + 26)
    )
  )
  const tooltipX = active
    ? active.x - tooltipW - 14 >= xStart + 4
      ? active.x - tooltipW - 14
      : Math.min(xEnd - tooltipW - 4, active.x + 14)
    : xStart + 4

  return (
    <div className='token-card flex h-full flex-col justify-between p-6'>
      <div className='mb-4 space-y-2'>
        <div className='flex items-center justify-between gap-4'>
          <h2 className='text-[15px] font-semibold whitespace-nowrap text-[var(--text-primary)]'>
            营收、成本与毛利率趋势
          </h2>
          <div className='inline-flex h-8 shrink-0 items-center gap-0.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-0.5'>
            {(['day', 'week'] as const).map((mode) => (
              <button
                key={mode}
                type='button'
                onClick={() => {
                  setGranularity(mode)
                  setHoverIdx(null)
                }}
                className={cn(
                  'h-full rounded-md px-3 text-[12px] whitespace-nowrap transition-colors',
                  granularity === mode
                    ? 'border border-[var(--border-subtle)] bg-[var(--bg-surface)] font-semibold text-[var(--brand-text)] shadow-xs'
                    : 'border border-transparent font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]'
                )}
              >
                {mode === 'day' ? '按日' : '按周'}
              </button>
            ))}
          </div>
        </div>
        <div className='flex flex-wrap items-center justify-between gap-3'>
          <p className='text-[12px] text-[var(--text-muted)]'>
            按统一基准币种 {reportingCurrency}{' '}
            实时折算，双轴展示营收、成本与毛利率波动
          </p>
          <div className='flex shrink-0 items-center gap-4 text-[12px] whitespace-nowrap text-[var(--text-secondary)]'>
            <span className='inline-flex items-center gap-1.5'>
              <span className='size-2.5 shrink-0 rounded-xs bg-[var(--chart-series-1)]' />
              净营收
            </span>
            <span className='inline-flex items-center gap-1.5'>
              <span className='size-2.5 shrink-0 rounded-xs border border-[var(--border-strong)] bg-[var(--chart-bar-muted)]' />
              上游成本
            </span>
            <span className='inline-flex items-center gap-1.5'>
              <span className='w-3 shrink-0 border-t-2 border-dashed border-[var(--chart-series-3)]' />
              毛利率 %
            </span>
          </div>
        </div>
      </div>

      {coords.length === 0 ? (
        <div className='flex h-[260px] items-center justify-center rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] text-[13px] text-[var(--text-muted)]'>
          所选时间范围内暂无趋势数据
        </div>
      ) : (
        <div className='relative w-full'>
          <svg
            className='h-[280px] w-full'
            viewBox='0 0 700 284'
            fill='none'
            role='img'
            aria-label='营收、成本与毛利率趋势组合图'
          >
            <defs>
              <linearGradient id='ovIndigoArea' x1='0' y1='0' x2='0' y2='1'>
                <stop
                  offset='0%'
                  stopColor='var(--chart-series-1)'
                  stopOpacity='0.2'
                />
                <stop
                  offset='100%'
                  stopColor='var(--chart-series-1)'
                  stopOpacity='0'
                />
              </linearGradient>
            </defs>

            {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
              const y = yBottom - ratio * chartH
              const moneyVal = ratio * maxMoney
              const pctVal = Math.round(ratio * maxPct)
              return (
                <g key={ratio}>
                  <line
                    x1={xStart}
                    y1={y}
                    x2={xEnd}
                    y2={y}
                    stroke={
                      ratio === 0
                        ? 'var(--chart-grid-strong)'
                        : 'var(--chart-grid)'
                    }
                    strokeWidth='1'
                  />
                  <text
                    x={xStart - 8}
                    y={y + 4}
                    textAnchor='end'
                    fill='var(--text-muted)'
                    fontSize='11'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {formatAxisMoney(moneyVal, symbol)}
                  </text>
                  <text
                    x={xEnd + 8}
                    y={y + 4}
                    textAnchor='start'
                    fill='var(--status-success)'
                    fontSize='11'
                    fontWeight='500'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {pctVal}%
                  </text>
                </g>
              )
            })}

            {coords.map((c, idx) => (
              <rect
                key={`bar-${c.point.fullDate}`}
                x={c.x - barWidth / 2}
                y={c.costY}
                width={barWidth}
                height={Math.max(0, yBottom - c.costY)}
                rx='3'
                fill={
                  idx === activeIdx
                    ? 'var(--chart-bar-active)'
                    : 'var(--chart-bar-muted)'
                }
              />
            ))}

            {coords.length >= 2 && (
              <>
                <path d={revArea} fill='url(#ovIndigoArea)' />
                <path
                  d={revLine}
                  stroke='var(--chart-series-1)'
                  strokeWidth='2.4'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
                <path
                  d={pctLine}
                  stroke='var(--chart-series-3)'
                  strokeWidth='1.8'
                  strokeDasharray='5 4'
                  strokeLinecap='round'
                  strokeLinejoin='round'
                />
              </>
            )}

            {active && (
              <>
                <line
                  x1={active.x}
                  y1={yTop}
                  x2={active.x}
                  y2={yBottom}
                  stroke='var(--chart-series-1)'
                  strokeWidth='1'
                  strokeDasharray='3 3'
                  opacity='0.65'
                />
                <circle
                  cx={active.x}
                  cy={active.revY}
                  r='4.5'
                  fill='var(--chart-series-1)'
                  stroke='var(--bg-surface)'
                  strokeWidth='2'
                />
                <circle
                  cx={active.x}
                  cy={active.pctY}
                  r='3.8'
                  fill='var(--chart-series-3)'
                  stroke='var(--bg-surface)'
                  strokeWidth='2'
                />
                <g transform={`translate(${tooltipX.toFixed(1)}, 10)`}>
                  <rect
                    x='0'
                    y='0'
                    width={tooltipW}
                    height='66'
                    rx='8'
                    fill='var(--chart-tooltip-bg)'
                    stroke='var(--chart-tooltip-border)'
                    strokeWidth='1'
                  />
                  <text
                    x='12'
                    y='20'
                    fill='#9CA3AF'
                    fontSize='11'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {active.point.fullDate}
                  </text>
                  <text
                    x='12'
                    y='38'
                    fill='#FFFFFF'
                    fontSize='11.5'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {tooltipLine1}
                  </text>
                  <text
                    x='12'
                    y='55'
                    fill='#34D399'
                    fontSize='11.5'
                    fontWeight='600'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {tooltipLine2}
                  </text>
                </g>
              </>
            )}

            {coords.map((c, idx) => (
              <g key={`hit-${c.point.fullDate}`}>
                {(idx % labelStride === 0 || idx === coords.length - 1) && (
                  <text
                    x={c.x}
                    y={268}
                    textAnchor='middle'
                    fill={
                      idx === activeIdx
                        ? 'var(--brand-text)'
                        : 'var(--text-muted)'
                    }
                    fontWeight={idx === activeIdx ? '600' : '400'}
                    fontSize='11'
                    fontFamily='JetBrains Mono, monospace'
                  >
                    {c.point.label}
                  </text>
                )}
                <rect
                  x={
                    c.x - Math.max(12, chartW / Math.max(coords.length, 1) / 2)
                  }
                  y={yTop}
                  width={Math.max(24, chartW / Math.max(coords.length, 1))}
                  height={chartH}
                  fill='transparent'
                  className='cursor-pointer'
                  onMouseEnter={() => setHoverIdx(idx)}
                  onClick={() => setHoverIdx(idx)}
                />
              </g>
            ))}
          </svg>
        </div>
      )}
    </div>
  )
}
