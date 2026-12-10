import { useId, useMemo } from 'react'
import {
  Activity,
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Coins,
  Receipt,
  TrendingUp,
} from 'lucide-react'
import {
  Area,
  AreaChart,
  Bar,
  BarChart,
  PolarAngleAxis,
  RadialBar,
  RadialBarChart,
} from 'recharts'
import { type SummaryCurrency } from '@/api/finance'
import { type AdminTimeseriesPoint } from '@/api/parity'
import { billingUnitLabel, isNegativeAtoms } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import { Card, CardContent } from '@/components/ui/card'
import { type ChartConfig, ChartContainer } from '@/components/ui/chart'
import { Amount } from '@/components/display/amount'
import {
  atomsToNumber,
  averageAtomsPerCharge,
  formatSignedPercent,
  marginRatePercent,
  ratioPercent,
} from './overview-metrics'

const sparklineConfig: ChartConfig = {
  value: { label: '趋势', color: 'var(--chart-1)' },
  requests: { label: '请求数', color: 'var(--chart-2)' },
}

function RevenueSparkline({ points }: { points: Array<{ value: number }> }) {
  const id = useId().replace(/:/g, '')
  if (points.length === 0) {
    return (
      <div className='flex h-11 w-24 shrink-0 items-end justify-end pb-1'>
        <div className='h-[2px] w-16 rounded-full bg-border' />
      </div>
    )
  }
  const plotted = points.length === 1 ? [{ value: 0 }, points[0]!] : points
  return (
    <ChartContainer
      config={sparklineConfig}
      className='aspect-auto h-11 w-24 shrink-0'
      style={{ width: 96, height: 44 }}
    >
      <AreaChart
        data={plotted}
        margin={{ top: 4, right: 2, left: 2, bottom: 2 }}
      >
        <defs>
          <linearGradient id={`kpi-rev-${id}`} x1='0' y1='0' x2='0' y2='1'>
            <stop offset='0%' stopColor='var(--chart-1)' stopOpacity={0.32} />
            <stop offset='100%' stopColor='var(--chart-1)' stopOpacity={0.02} />
          </linearGradient>
        </defs>
        <Area
          type='monotone'
          dataKey='value'
          stroke='var(--chart-1)'
          strokeWidth={2}
          fill={`url(#kpi-rev-${id})`}
          dot={false}
          isAnimationActive={false}
        />
      </AreaChart>
    </ChartContainer>
  )
}

function RequestSparkBars({ points }: { points: Array<{ requests: number }> }) {
  if (points.length === 0) {
    return (
      <div className='flex h-11 w-24 shrink-0 items-end justify-end pb-1'>
        <div className='h-[2px] w-16 rounded-full bg-border' />
      </div>
    )
  }
  const sliced = points.slice(-14)
  return (
    <ChartContainer
      config={sparklineConfig}
      className='aspect-auto h-11 w-24 shrink-0'
      style={{ width: 96, height: 44 }}
    >
      <BarChart data={sliced} margin={{ top: 4, right: 0, left: 0, bottom: 0 }}>
        <Bar
          dataKey='requests'
          fill='var(--chart-2)'
          radius={[2, 2, 0, 0]}
          maxBarSize={10}
          isAnimationActive={false}
        />
      </BarChart>
    </ChartContainer>
  )
}

function MarginGauge({
  rate,
  negative,
  pending,
}: {
  rate: number | null
  negative: boolean
  pending: boolean
}) {
  const clamped = rate === null ? 0 : Math.min(100, Math.max(0, Math.abs(rate)))
  const stroke = pending
    ? 'var(--chart-neutral)'
    : negative
      ? 'var(--chart-negative)'
      : 'var(--chart-positive)'
  const gaugeConfig: ChartConfig = {
    rate: { label: '毛利率', color: stroke },
  }
  const data = [{ name: 'margin', rate: clamped, fill: stroke }]
  return (
    <div className='relative flex h-16 w-16 shrink-0 items-center justify-center'>
      <ChartContainer
        config={gaugeConfig}
        className='aspect-square h-16 w-16'
        style={{ width: 64, height: 64 }}
      >
        <RadialBarChart
          data={data}
          innerRadius='70%'
          outerRadius='100%'
          startAngle={90}
          endAngle={-270}
          barSize={6}
        >
          <PolarAngleAxis
            type='number'
            domain={[0, 100]}
            angleAxisId={0}
            tick={false}
          />
          <RadialBar
            background={{ fill: 'var(--muted)' }}
            dataKey='rate'
            cornerRadius={6}
            isAnimationActive={false}
          />
        </RadialBarChart>
      </ChartContainer>
      <span
        className={cn(
          'pointer-events-none absolute font-mono text-[11px] font-semibold tabular-nums',
          pending
            ? 'text-muted-foreground'
            : negative
              ? 'text-destructive'
              : 'text-emerald-600 dark:text-emerald-400'
        )}
      >
        {rate === null
          ? '—'
          : formatSignedPercent(rate, 0, {
              showPlus: true,
              compactLarge: true,
            })}
      </span>
    </div>
  )
}

export function KpiHeroStrip({
  summary,
  timeseriesItems,
}: {
  summary: SummaryCurrency
  timeseriesItems: AdminTimeseriesPoint[]
}) {
  const { currency } = summary
  const marginRate = marginRatePercent(
    summary.gross_margin_atoms,
    summary.net_customer_revenue_atoms
  )
  const costRate = ratioPercent(
    summary.supplier_cost_atoms,
    summary.net_customer_revenue_atoms
  )
  const avgTicket = averageAtomsPerCharge(
    summary.net_customer_revenue_atoms,
    summary.charge_count
  )
  const marginNegative =
    summary.gross_margin_atoms !== null &&
    isNegativeAtoms(summary.gross_margin_atoms)
  const hasRefund = BigInt(summary.customer_refunded_atoms || '0') > 0n

  const { revPoints, reqPoints } = useMemo(() => {
    const byBucket = new Map<string, { atoms: bigint; requests: number }>()
    for (const item of timeseriesItems) {
      if (item.currency !== currency) continue
      const existing = byBucket.get(item.bucket)
      const val = BigInt(item.customer_atoms || '0')
      if (existing) {
        existing.atoms += val
        existing.requests += item.request_count
      } else {
        byBucket.set(item.bucket, {
          atoms: val,
          requests: item.request_count,
        })
      }
    }
    const sorted = [...byBucket.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([, v]) => v)
    return {
      revPoints: sorted.map(({ atoms }) => ({
        value: atomsToNumber(atoms.toString()),
      })),
      reqPoints: sorted.map(({ requests }) => ({ requests })),
    }
  }, [timeseriesItems, currency])

  const costBarWidth =
    costRate === null ? 0 : Math.min(100, Math.max(0, costRate))
  const costBarTone =
    costRate === null
      ? 'bg-muted-foreground/30'
      : costRate > 95
        ? 'bg-destructive'
        : costRate > 75
          ? 'bg-amber-500'
          : 'bg-chart-1'

  return (
    <div className='grid gap-4 sm:grid-cols-2 xl:grid-cols-4'>
      <Card className='relative overflow-hidden py-4 transition-colors hover:border-foreground/20'>
        <CardContent className='flex h-full flex-col justify-between gap-3 px-5'>
          <div className='flex items-start justify-between gap-2'>
            <div className='min-w-0 space-y-1'>
              <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
                <TrendingUp className='size-3.5 text-chart-1' />
                <span>净收入</span>
              </div>
              <div className='text-2xl font-bold tracking-tight break-words tabular-nums'>
                <Amount
                  atoms={summary.net_customer_revenue_atoms}
                  currency={currency}
                  compact
                  className='whitespace-normal'
                />
              </div>
            </div>
            <RevenueSparkline points={revPoints} />
          </div>
          <div className='flex flex-wrap items-center gap-x-2 gap-y-0.5 border-t pt-2.5 text-xs text-muted-foreground'>
            <span>
              账单{' '}
              <Amount
                atoms={summary.customer_billed_atoms}
                compact
                className='font-medium text-foreground'
              />
            </span>
            <span>·</span>
            <span>
              {hasRefund ? (
                <>
                  退款{' '}
                  <Amount
                    atoms={summary.customer_refunded_atoms}
                    compact
                    className='font-medium text-amber-600 dark:text-amber-400'
                  />
                </>
              ) : (
                '零退款'
              )}
            </span>
          </div>
        </CardContent>
      </Card>

      <Card className='relative overflow-hidden py-4 transition-colors hover:border-foreground/20'>
        <CardContent className='flex h-full flex-col justify-between gap-3 px-5'>
          <div className='space-y-1'>
            <div className='flex items-center justify-between gap-2'>
              <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
                <Coins className='size-3.5 text-chart-5' />
                <span>上游成本</span>
              </div>
              {summary.supplier_cost_atoms === null ? (
                <Badge
                  variant='outline'
                  className='border-amber-500/40 bg-amber-500/10 px-1.5 py-0 text-[10px] text-amber-700 dark:text-amber-300'
                >
                  <AlertTriangle className='mr-0.5 size-2.5' />
                  缺汇率
                </Badge>
              ) : (
                costRate !== null && (
                  <span className='font-mono text-xs text-muted-foreground tabular-nums'>
                    占营收 {costRate.toFixed(1)}%
                  </span>
                )
              )}
            </div>
            <div className='text-2xl font-bold tracking-tight break-words tabular-nums'>
              {summary.supplier_cost_atoms === null ? (
                <span>待折算</span>
              ) : (
                <Amount
                  atoms={summary.supplier_cost_atoms}
                  currency={currency}
                  compact
                  className='whitespace-normal'
                />
              )}
            </div>
          </div>
          <div className='space-y-1.5 border-t pt-2.5'>
            {summary.supplier_cost_atoms === null ? (
              <p className='text-xs text-amber-700 dark:text-amber-400'>
                {summary.unconverted_supplier_currencies?.length
                  ? `缺少汇率（${summary.unconverted_supplier_currencies.join('、')}）`
                  : '暂无可用汇率，成本待折算'}
              </p>
            ) : (
              <>
                <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                  <div
                    className={cn(
                      'h-full rounded-full transition-all',
                      costBarTone
                    )}
                    style={{ width: `${costBarWidth}%` }}
                  />
                </div>
                <p className='text-xs text-muted-foreground'>
                  {costRate === null
                    ? '暂无营收基数'
                    : `每 100 ${billingUnitLabel(currency)} 营收对应成本 ${costRate.toFixed(1)}`}
                </p>
              </>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className='relative overflow-hidden py-4 transition-colors hover:border-foreground/20'>
        <CardContent className='flex h-full flex-col justify-between gap-3 px-5'>
          <div className='flex items-start justify-between gap-2'>
            <div className='min-w-0 space-y-1'>
              <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
                {marginNegative ? (
                  <ArrowDownRight className='size-3.5 text-destructive' />
                ) : (
                  <ArrowUpRight className='size-3.5 text-emerald-600 dark:text-emerald-400' />
                )}
                <span>毛利</span>
              </div>
              <div
                className={cn(
                  'text-2xl font-bold tracking-tight break-words tabular-nums',
                  summary.gross_margin_atoms !== null &&
                    !marginNegative &&
                    BigInt(summary.gross_margin_atoms) > 0n &&
                    'text-emerald-600 dark:text-emerald-400'
                )}
              >
                {summary.gross_margin_atoms === null ? (
                  <span>待折算</span>
                ) : (
                  <Amount
                    atoms={summary.gross_margin_atoms}
                    currency={currency}
                    compact
                    className='whitespace-normal'
                  />
                )}
              </div>
            </div>
            <MarginGauge
              rate={marginRate}
              negative={marginNegative}
              pending={summary.gross_margin_atoms === null}
            />
          </div>
          <div className='flex items-center justify-between border-t pt-2.5 text-xs text-muted-foreground'>
            <span>
              {summary.gross_margin_atoms === null
                ? '补齐汇率后自动核算'
                : marginRate === null
                  ? '毛利率暂无基数'
                  : marginNegative
                    ? `毛利率 ${marginRate.toFixed(1)}%（倒挂）`
                    : `毛利率 ${marginRate.toFixed(1)}%`}
            </span>
            {marginRate !== null && (
              <Badge
                variant={marginNegative ? 'destructive' : 'secondary'}
                className='px-1.5 py-0 font-mono text-[10px] tabular-nums'
              >
                {marginNegative ? '亏损' : marginRate >= 30 ? '健康' : '偏低'}
              </Badge>
            )}
          </div>
        </CardContent>
      </Card>

      <Card className='relative overflow-hidden py-4 transition-colors hover:border-foreground/20'>
        <CardContent className='flex h-full flex-col justify-between gap-3 px-5'>
          <div className='flex items-start justify-between gap-2'>
            <div className='min-w-0 space-y-1'>
              <div className='flex items-center gap-1.5 text-xs font-medium text-muted-foreground'>
                <Receipt className='size-3.5 text-chart-2' />
                <span>费用笔数</span>
              </div>
              <div className='text-2xl font-bold tracking-tight tabular-nums'>
                {summary.charge_count.toLocaleString('zh-CN')}
              </div>
            </div>
            <RequestSparkBars points={reqPoints} />
          </div>
          <div className='flex flex-wrap items-center justify-between gap-1 border-t pt-2.5 text-xs text-muted-foreground'>
            <span className='inline-flex items-center gap-1'>
              <Activity className='size-3' />
              {avgTicket ? (
                <>
                  笔均{' '}
                  <Amount
                    atoms={avgTicket}
                    currency={currency}
                    compact
                    className='font-medium text-foreground'
                  />
                </>
              ) : (
                '暂无计费请求'
              )}
            </span>
            <span>审核承担 {summary.moderation_absorbed_count} 笔</span>
          </div>
        </CardContent>
      </Card>
    </div>
  )
}
