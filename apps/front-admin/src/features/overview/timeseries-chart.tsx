import { useId, useMemo, useState } from 'react'
import { useQuery, type UseQueryResult } from '@tanstack/react-query'
import { parityApi } from '@/api'
import {
  dailyUsageBuckets,
  hourlyUsageBuckets,
  sumUsageTokenCounts,
  totalUsageTokens,
} from '@gateway/kernel'
import { TrendingUp } from 'lucide-react'
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  XAxis,
  YAxis,
} from 'recharts'
import { type AdminTimeseriesPoint } from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
import { atomsToDecimal, billingUnitLabel } from '@/lib/money'
import { cn } from '@/lib/utils'
import { Badge } from '@/components/ui/badge'
import {
  type ChartConfig,
  ChartContainer,
  ChartLegend,
  ChartLegendContent,
  ChartTooltip,
} from '@/components/ui/chart'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import {
  buildTimeseriesQueryParams,
  formatAxisAmount,
  formatCompactCount,
} from './overview-metrics'

type Metric = 'requests' | 'tokens' | 'revenue'

const metricLabels: Record<Metric, string> = {
  requests: '请求数',
  tokens: 'Token 用量',
  revenue: '账单金额',
}

function metricValue(point: AdminTimeseriesPoint, metric: Metric): number {
  if (metric === 'requests') return point.request_count
  if (metric === 'tokens') return Number(totalUsageTokens(point))
  const parsed = Number(point.customer_decimal)
  return Number.isFinite(parsed) ? parsed : 0
}

function formatRevenue(atoms: string | bigint, currency: string) {
  return atomsToDecimal(atoms) + ' ' + billingUnitLabel(currency)
}

function formatMetric(value: number) {
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
}

function formatAxisTick(value: number, metric: Metric) {
  if (value === 0) return '0'
  if (metric === 'revenue') return formatAxisAmount(value)
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`
  if (value >= 1000) return `${(value / 1000).toFixed(1)}k`
  return String(Math.round(value))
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
    cache_write_tokens: 0,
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
  const { buckets, singleLocalDay } =
    granularity === 'hour'
      ? hourlyUsageBuckets(items)
      : { buckets: dailyUsageBuckets(items), singleLocalDay: false }
  if (buckets.length === 0) return { points: items, singleLocalDay }
  const points = buckets.map(({ bucket, entries }) => {
    const first = entries[0]
    if (!first) return emptyAdminPoint(bucket, fallbackCurrency)
    const point = { ...first, bucket }
    for (const item of entries.slice(1)) {
      point.request_count += item.request_count
      Object.assign(point, sumUsageTokenCounts(point, item))
      if (point.currency === item.currency) {
        point.customer_atoms = (
          BigInt(point.customer_atoms) + BigInt(item.customer_atoms)
        ).toString()
        point.customer_decimal = atomsToDecimal(point.customer_atoms)
      }
    }
    return point
  })
  return { points, singleLocalDay }
}

function shortBucket(
  bucket: string,
  granularity: 'day' | 'hour',
  singleLocalDay: boolean
) {
  if (granularity === 'day') return bucket.slice(5, 10)
  const local = formatDateTime(bucket)
  return singleLocalDay ? local.slice(11, 16) : local.slice(5, 16)
}

function groupByCurrency(items: AdminTimeseriesPoint[]) {
  const groups = new Map<string, AdminTimeseriesPoint[]>()
  for (const item of items) {
    const group = groups.get(item.currency)
    if (group) group.push(item)
    else groups.set(item.currency, [item])
  }
  return [...groups].sort(([left], [right]) => left.localeCompare(right))
}

type ChartDatum = {
  bucket: string
  point: AdminTimeseriesPoint
  value: number
  inputTokens: number
  cachedTokens: number
  cacheWriteTokens: number
  outputTokens: number
}

const singleSeriesConfig: ChartConfig = {
  value: { label: '数值', color: 'var(--chart-1)' },
}

const tokenSeriesConfig: ChartConfig = {
  inputTokens: { label: '常规输入', color: 'var(--chart-1)' },
  cachedTokens: { label: '缓存命中', color: 'var(--chart-2)' },
  cacheWriteTokens: { label: '缓存写入', color: 'var(--chart-3)' },
  outputTokens: { label: '模型输出', color: 'var(--chart-5)' },
}

export function OverviewTimeseries({
  currency,
  billingAccountId,
  from,
  to,
  granularity: controlledGranularity,
  onGranularityChange,
  externalQuery,
  currencyFilter,
}: {
  currency?: string
  billingAccountId?: string
  from?: string
  to?: string
  granularity?: 'hour' | 'day'
  onGranularityChange?: (next: 'hour' | 'day') => void
  externalQuery?: UseQueryResult<{
    granularity: string
    items: AdminTimeseriesPoint[]
  }>
  currencyFilter?: string
}) {
  const [internalGranularity, setInternalGranularity] = useState<
    'hour' | 'day'
  >('hour')
  const [metric, setMetric] = useState<Metric>('requests')

  const granularity = controlledGranularity ?? internalGranularity
  const setGranularity = (next: 'hour' | 'day') => {
    if (onGranularityChange) onGranularityChange(next)
    else setInternalGranularity(next)
  }

  const queryParams = useMemo(
    () =>
      buildTimeseriesQueryParams({
        granularity,
        currency,
        billingAccountId,
        from,
        to,
      }),
    [granularity, currency, billingAccountId, from, to]
  )

  const internalQuery = useQuery({
    queryKey: ['analytics-timeseries', queryParams],
    queryFn: () => parityApi.getAnalyticsTimeseries(queryParams),
    enabled: !externalQuery,
  })

  const query = externalQuery ?? internalQuery

  return (
    <SectionCard
      className='h-full'
      title='用量与营收趋势'
      description='支持请求趋势、Token 堆叠构成及分币种账单走势，纵轴从 0 起步。'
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
                onClick={() => setGranularity(item)}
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
        {({ items: rawItems }) => {
          const items = currencyFilter
            ? rawItems.filter((item) => item.currency === currencyFilter)
            : rawItems
          if (items.length === 0) {
            return (
              <div className='flex min-h-[240px] flex-col items-center justify-center rounded-lg border border-dashed text-sm text-muted-foreground'>
                所选范围内暂无趋势数据。
              </div>
            )
          }
          if (metric !== 'revenue') {
            return (
              <TimeseriesChart
                key={`${granularity}-${metric}-${currencyFilter ?? 'all'}`}
                items={items}
                granularity={granularity}
                metric={metric}
              />
            )
          }
          return (
            <div className='space-y-6'>
              {groupByCurrency(items).map(([code, entries]) => (
                <TimeseriesChart
                  key={`${granularity}-${metric}-${code}`}
                  items={entries}
                  granularity={granularity}
                  metric={metric}
                  currency={code}
                />
              ))}
            </div>
          )
        }}
      </QueryContent>
    </SectionCard>
  )
}

function TimeseriesTooltip({
  active,
  payload,
  granularity,
  metric,
  currency,
}: {
  active?: boolean
  payload?: ReadonlyArray<{ payload?: ChartDatum }>
  granularity: 'day' | 'hour'
  metric: Metric
  currency?: string
}) {
  const datum = payload?.[0]?.payload
  if (!active || !datum) return null
  const { point } = datum
  const totalTokens = totalUsageTokens(point)
  const cached = BigInt(point.cached_input_tokens)
  const cacheWrite = BigInt(point.cache_write_tokens ?? 0)
  const reasoning = BigInt(point.reasoning_tokens)

  return (
    <div className='min-w-[200px] rounded-lg border border-border/60 bg-popover/95 px-3 py-2.5 text-xs text-popover-foreground shadow-lg backdrop-blur-xs'>
      <div className='font-medium text-foreground'>
        {granularity === 'hour'
          ? formatDateTime(point.bucket, true)
          : point.bucket}
      </div>
      <div className='mt-1 font-mono text-sm font-semibold text-chart-1 tabular-nums'>
        {metric === 'revenue'
          ? formatRevenue(point.customer_atoms, currency!)
          : metric === 'tokens'
            ? `${totalTokens.toLocaleString('zh-CN')} tokens`
            : `${formatMetric(point.request_count)} 次请求`}
      </div>
      <div className='mt-1.5 border-t pt-1.5 text-[11px] text-muted-foreground'>
        请求 {point.request_count} · 输入{' '}
        {BigInt(point.input_tokens).toLocaleString('zh-CN')} · 输出{' '}
        {BigInt(point.output_tokens).toLocaleString('zh-CN')}
        {cached > 0n ? ` · 缓存 ${cached.toLocaleString('zh-CN')}` : ''}
        {cacheWrite > 0n
          ? ` · 缓存写 ${cacheWrite.toLocaleString('zh-CN')}`
          : ''}
        {reasoning > 0n ? ` · 推理 ${reasoning.toLocaleString('zh-CN')}` : ''}
      </div>
    </div>
  )
}

function TimeseriesChart({
  items,
  granularity,
  metric,
  currency,
}: {
  items: AdminTimeseriesPoint[]
  granularity: 'day' | 'hour'
  metric: Metric
  currency?: string
}) {
  const gradientId = useId().replace(/:/g, '')

  const { points: series, singleLocalDay } = useMemo(
    () =>
      buildContinuousAdminSeries(
        items,
        granularity,
        currency ?? items[0]!.currency
      ),
    [items, granularity, currency]
  )

  const chartData: ChartDatum[] = useMemo(
    () =>
      series.map((point) => ({
        bucket: point.bucket,
        point,
        value: metricValue(point, metric),
        inputTokens: Number(BigInt(point.input_tokens)),
        cachedTokens: Number(BigInt(point.cached_input_tokens)),
        cacheWriteTokens: Number(BigInt(point.cache_write_tokens ?? 0)),
        outputTokens: Number(BigInt(point.output_tokens)),
      })),
    [series, metric]
  )

  const hasCacheWrite = useMemo(
    () => chartData.some((item) => item.cacheWriteTokens > 0),
    [chartData]
  )

  const { total, peakLabel, avgValue, nonZeroBuckets } = useMemo(() => {
    const totalText =
      metric === 'revenue'
        ? formatRevenue(
            items.reduce((acc, item) => acc + BigInt(item.customer_atoms), 0n),
            currency!
          )
        : metric === 'tokens'
          ? items
              .reduce((sum, point) => sum + totalUsageTokens(point), 0n)
              .toLocaleString('zh-CN')
          : formatMetric(
              items.reduce((acc, item) => acc + metricValue(item, metric), 0)
            )
    let peak = chartData[0]
    let sumVal = 0
    let activeCount = 0
    for (const datum of chartData) {
      sumVal += datum.value
      if (datum.value > 0) activeCount += 1
      if (!peak || datum.value > peak.value) peak = datum
    }
    const peakText =
      peak && peak.value > 0
        ? metric === 'revenue'
          ? `${formatAxisAmount(peak.value)} ${billingUnitLabel(currency!)}`
          : formatCompactCount(peak.value)
        : null
    const avg = chartData.length > 0 ? sumVal / chartData.length : 0
    return {
      total: totalText,
      peakLabel: peakText
        ? `${peakText}（${shortBucket(peak!.bucket, granularity, singleLocalDay)}）`
        : null,
      avgValue: avg,
      nonZeroBuckets: activeCount,
    }
  }, [items, chartData, metric, currency, granularity, singleLocalDay])

  const showAllDots = series.length <= 32
  const isStackedTokens = metric === 'tokens'

  const renderAreaDot = (props: {
    cx?: number
    cy?: number
    index?: number
    payload?: ChartDatum
  }) => {
    const { cx, cy, index, payload } = props
    if (cx === undefined || cy === undefined || !payload) {
      return <g key={`empty-${index ?? 0}`} />
    }
    const isEndpoint = index === 0 || index === series.length - 1
    const visible = showAllDots || isEndpoint || payload.value > 0
    return (
      <circle
        key={payload.bucket}
        data-bucket={payload.bucket}
        cx={cx}
        cy={cy}
        r={visible ? (payload.value > 0 ? 3.5 : 2.5) : 2.5}
        fill={visible ? 'var(--background)' : 'transparent'}
        stroke={visible ? 'var(--chart-1)' : 'transparent'}
        strokeWidth={visible ? 2 : 0}
      />
    )
  }

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
        <div className='flex flex-wrap items-center gap-2'>
          {currency && (
            <Badge variant='secondary' className='font-mono text-[11px]'>
              {billingUnitLabel(currency)}
            </Badge>
          )}
          <span>
            区间合计（{metricLabels[metric]}）：
            <strong className='font-mono text-sm text-foreground tabular-nums'>
              {total}
            </strong>
          </span>
          {peakLabel && (
            <span className='inline-flex items-center gap-1 rounded-md bg-muted/60 px-2 py-0.5 text-[11px]'>
              <TrendingUp className='size-3 text-chart-1' />
              峰值 {peakLabel}
            </span>
          )}
        </div>
        <span className='font-mono tabular-nums'>
          共 {series.length} 个时间点
        </span>
      </div>

      <ChartContainer
        config={isStackedTokens ? tokenSeriesConfig : singleSeriesConfig}
        className='aspect-auto h-[264px] w-full'
        style={{ width: '100%', height: 264 }}
        role='img'
        aria-label={[metricLabels[metric] + '趋势图', currency]
          .filter(Boolean)
          .join(' ')}
        data-bucket-count={series.length}
      >
        <AreaChart
          data={chartData}
          margin={{ top: 12, right: 12, left: 4, bottom: 4 }}
        >
          <defs>
            <linearGradient
              id={`ts-primary-${gradientId}`}
              x1='0'
              y1='0'
              x2='0'
              y2='1'
            >
              <stop offset='5%' stopColor='var(--chart-1)' stopOpacity={0.3} />
              <stop
                offset='95%'
                stopColor='var(--chart-1)'
                stopOpacity={0.02}
              />
            </linearGradient>
            <linearGradient
              id={`ts-cached-${gradientId}`}
              x1='0'
              y1='0'
              x2='0'
              y2='1'
            >
              <stop offset='5%' stopColor='var(--chart-2)' stopOpacity={0.34} />
              <stop
                offset='95%'
                stopColor='var(--chart-2)'
                stopOpacity={0.03}
              />
            </linearGradient>
            <linearGradient
              id={`ts-write-${gradientId}`}
              x1='0'
              y1='0'
              x2='0'
              y2='1'
            >
              <stop offset='5%' stopColor='var(--chart-3)' stopOpacity={0.3} />
              <stop
                offset='95%'
                stopColor='var(--chart-3)'
                stopOpacity={0.03}
              />
            </linearGradient>
            <linearGradient
              id={`ts-output-${gradientId}`}
              x1='0'
              y1='0'
              x2='0'
              y2='1'
            >
              <stop offset='5%' stopColor='var(--chart-5)' stopOpacity={0.3} />
              <stop
                offset='95%'
                stopColor='var(--chart-5)'
                stopOpacity={0.03}
              />
            </linearGradient>
          </defs>

          <CartesianGrid vertical={false} strokeDasharray='3 3' />
          <XAxis
            dataKey='bucket'
            tickLine={false}
            axisLine={false}
            tickMargin={8}
            minTickGap={32}
            padding={{ left: 10, right: 10 }}
            tickFormatter={(value: string) =>
              shortBucket(value, granularity, singleLocalDay)
            }
          />
          <YAxis
            tickLine={false}
            axisLine={false}
            width={48}
            domain={[0, 'auto']}
            allowDecimals={metric === 'revenue'}
            padding={{ top: 8, bottom: 6 }}
            tickFormatter={(value: number) => formatAxisTick(value, metric)}
          />
          <ChartTooltip
            cursor={{
              stroke: 'var(--chart-1)',
              strokeWidth: 1,
              strokeDasharray: '3 3',
            }}
            content={
              <TimeseriesTooltip
                granularity={granularity}
                metric={metric}
                currency={currency}
              />
            }
          />

          {!isStackedTokens && avgValue > 0 && nonZeroBuckets >= 2 && (
            <ReferenceLine
              y={avgValue}
              stroke='var(--muted-foreground)'
              strokeOpacity={0.45}
              strokeDasharray='4 4'
              label={{
                value: `均值 ${formatAxisTick(avgValue, metric)}`,
                position: 'insideTopRight',
                fill: 'var(--muted-foreground)',
                fontSize: 10,
              }}
            />
          )}

          {isStackedTokens ? (
            <>
              <Area
                type='monotone'
                dataKey='inputTokens'
                stackId='tokens'
                stroke='var(--chart-1)'
                strokeWidth={2}
                fill={`url(#ts-primary-${gradientId})`}
                isAnimationActive={false}
              />
              <Area
                type='monotone'
                dataKey='cachedTokens'
                stackId='tokens'
                stroke='var(--chart-2)'
                strokeWidth={2}
                fill={`url(#ts-cached-${gradientId})`}
                isAnimationActive={false}
              />
              {hasCacheWrite && (
                <Area
                  type='monotone'
                  dataKey='cacheWriteTokens'
                  stackId='tokens'
                  stroke='var(--chart-3)'
                  strokeWidth={2}
                  fill={`url(#ts-write-${gradientId})`}
                  isAnimationActive={false}
                />
              )}
              <Area
                type='monotone'
                dataKey='outputTokens'
                stackId='tokens'
                stroke='var(--chart-5)'
                strokeWidth={2}
                fill={`url(#ts-output-${gradientId})`}
                isAnimationActive={false}
              />
              <ChartLegend content={<ChartLegendContent />} />
            </>
          ) : (
            <Area
              type='monotone'
              dataKey='value'
              baseValue={0}
              stroke='var(--chart-1)'
              strokeWidth={2.25}
              fill={`url(#ts-primary-${gradientId})`}
              dot={renderAreaDot}
              activeDot={{
                r: 5,
                stroke: 'var(--background)',
                strokeWidth: 2,
                fill: 'var(--chart-1)',
              }}
              isAnimationActive={false}
            />
          )}
        </AreaChart>
      </ChartContainer>
    </div>
  )
}
