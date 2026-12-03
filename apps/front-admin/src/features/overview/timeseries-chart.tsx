import { useMemo, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { parityApi } from '@/api'
import { type AdminTimeseriesPoint } from '@/api/parity'
import { Button } from '@/components/ui/button'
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
    const text = value >= 1 ? value.toFixed(4) : value.toPrecision(4)
    return currency ? `${text} ${currency}` : text
  }
  return new Intl.NumberFormat('zh-CN').format(Math.round(value))
}

function shortBucket(bucket: string, granularity: 'day' | 'hour') {
  if (granularity === 'day') return bucket.slice(5, 10)
  return bucket.slice(5, 16).replace('T', ' ')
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
  const [granularity, setGranularity] = useState<'day' | 'hour'>('day')
  const [metric, setMetric] = useState<Metric>('requests')
  const [selectedCurrency, setSelectedCurrency] = useState<string>('')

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
      description='按时间聚合请求数、Token（含缓存与推理）及客户账单金额。'
      actions={
        <div className='flex flex-wrap gap-2'>
          <div className='flex gap-1' role='group' aria-label='时间粒度'>
            {(['day', 'hour'] as const).map((item) => (
              <Button
                key={item}
                size='sm'
                variant={granularity === item ? 'secondary' : 'outline'}
                onClick={() => setGranularity(item)}
              >
                {item === 'day' ? '按天' : '按小时'}
              </Button>
            ))}
          </div>
          <div className='flex gap-1' role='group' aria-label='趋势指标'>
            {(['requests', 'tokens', 'revenue'] as const).map((item) => (
              <Button
                key={item}
                size='sm'
                variant={metric === item ? 'secondary' : 'outline'}
                onClick={() => setMetric(item)}
              >
                {metricLabels[item]}
              </Button>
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
          const byBucket = new Map<string, AdminTimeseriesPoint>()
          for (const item of visibleItems) {
            const existing = byBucket.get(item.bucket)
            if (!existing) {
              byBucket.set(item.bucket, { ...item })
            } else {
              existing.request_count += item.request_count
              existing.input_tokens += item.input_tokens
              existing.output_tokens += item.output_tokens
              existing.cached_input_tokens += item.cached_input_tokens
              existing.reasoning_tokens += item.reasoning_tokens
              if (existing.currency === item.currency) {
                const sum =
                  (Number(existing.customer_decimal) || 0) +
                  (Number(item.customer_decimal) || 0)
                existing.customer_decimal = String(sum)
              }
            }
          }
          const series = Array.from(byBucket.values())
          const values = series.map((point) => metricValue(point, metric))
          const max = Math.max(...values, 1)
          const total = values.reduce((acc, value) => acc + value, 0)
          const singleCurrency = activeCurrency
          const width = 760
          const height = 180
          const barGap = 4
          const barWidth = Math.max(
            6,
            Math.floor((width - barGap * series.length) / series.length)
          )

          return (
            <div className='space-y-3'>
              <div className='flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground'>
                <div className='flex flex-wrap items-center gap-2'>
                  <span>
                    区间合计（{metricLabels[metric]}）：
                    <strong className='text-foreground'>
                      {formatMetric(total, metric, singleCurrency)}
                    </strong>
                  </span>
                  {metric === 'revenue' && currencies.length > 1 && (
                    <div
                      className='flex gap-1'
                      role='group'
                      aria-label='币种切换'
                    >
                      {currencies.map((code) => (
                        <Button
                          key={code}
                          size='sm'
                          variant={
                            activeCurrency === code ? 'secondary' : 'outline'
                          }
                          className='h-6 px-2 text-xs'
                          onClick={() => setSelectedCurrency(code)}
                        >
                          {code}
                        </Button>
                      ))}
                    </div>
                  )}
                </div>
                <span>共 {series.length} 个时间分桶</span>
              </div>
              <div className='w-full overflow-x-auto'>
                <svg
                  viewBox={`0 0 ${Math.max(width, series.length * (barWidth + barGap))} ${height + 26}`}
                  className='h-52 w-full min-w-[480px]'
                  role='img'
                  aria-label={`${metricLabels[metric]}趋势图`}
                >
                  {series.map((point, index) => {
                    const value = values[index] ?? 0
                    const barHeight = Math.max(
                      2,
                      Math.round((value / max) * (height - 16))
                    )
                    const x = index * (barWidth + barGap)
                    const y = height - barHeight
                    const showLabel =
                      series.length <= 12 ||
                      index === 0 ||
                      index === series.length - 1 ||
                      index % Math.ceil(series.length / 8) === 0
                    return (
                      <g key={point.bucket}>
                        <rect
                          x={x}
                          y={y}
                          width={barWidth}
                          height={barHeight}
                          rx={3}
                          className='fill-primary/80 transition-opacity hover:fill-primary'
                        >
                          <title>{`${point.bucket}: ${formatMetric(value, metric, singleCurrency)}（输入 ${point.input_tokens} / 输出 ${point.output_tokens} / 缓存 ${point.cached_input_tokens} / 推理 ${point.reasoning_tokens}）`}</title>
                        </rect>
                        {showLabel && (
                          <text
                            x={x + barWidth / 2}
                            y={height + 16}
                            textAnchor='middle'
                            className='fill-muted-foreground text-[10px]'
                          >
                            {shortBucket(point.bucket, granularity)}
                          </text>
                        )}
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
