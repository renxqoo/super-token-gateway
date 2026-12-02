import { useState } from 'react'
import { type UsageTimeseriesPoint } from '@/api/billing'
import { Button } from '@/components/ui/button'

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

function shortLabel(bucket: string, granularity: 'day' | 'hour') {
  return granularity === 'day'
    ? bucket.slice(5, 10)
    : bucket.slice(5, 16).replace('T', ' ')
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
  if (items.length === 0) {
    return (
      <p className='py-8 text-center text-sm text-muted-foreground'>
        当前时间范围内暂无调用数据。
      </p>
    )
  }
  const values = items.map((point) => pointMetric(point, metric))
  const max = Math.max(...values, 0.000001)
  const total = values.reduce((acc, value) => acc + value, 0)
  const width = 760
  const height = 180
  const gap = 4
  const barWidth = Math.max(
    8,
    Math.floor((width - gap * items.length) / items.length)
  )

  return (
    <div className='space-y-3'>
      <div className='flex flex-wrap items-center justify-between gap-2'>
        <div className='text-xs text-muted-foreground'>
          区间合计（{labels[metric]}）：
          <strong className='text-foreground'>
            {formatVal(total, metric, currency)}
          </strong>
        </div>
        <div className='flex gap-1' role='group' aria-label='图表指标'>
          {(['spend', 'requests', 'tokens'] as const).map((item) => (
            <Button
              key={item}
              size='sm'
              variant={metric === item ? 'secondary' : 'outline'}
              onClick={() => setMetric(item)}
            >
              {labels[item]}
            </Button>
          ))}
        </div>
      </div>
      <div className='w-full overflow-x-auto'>
        <svg
          viewBox={`0 0 ${Math.max(width, items.length * (barWidth + gap))} ${height + 26}`}
          className='h-52 w-full min-w-[460px]'
          role='img'
          aria-label={`${labels[metric]}趋势图`}
        >
          {items.map((point, index) => {
            const val = values[index] ?? 0
            const barHeight = Math.max(
              2,
              Math.round((val / max) * (height - 16))
            )
            const x = index * (barWidth + gap)
            const y = height - barHeight
            const showLabel =
              items.length <= 12 ||
              index === 0 ||
              index === items.length - 1 ||
              index % Math.ceil(items.length / 8) === 0
            return (
              <g key={point.bucket}>
                <rect
                  x={x}
                  y={y}
                  width={barWidth}
                  height={barHeight}
                  rx={3}
                  className='fill-primary/85 hover:fill-primary'
                >
                  <title>{`${point.bucket}: ${formatVal(val, metric, currency)}（请求 ${point.request_count}，输入 ${point.input_tokens}，输出 ${point.output_tokens}，缓存 ${point.cached_input_tokens}，推理 ${point.reasoning_tokens}）`}</title>
                </rect>
                {showLabel && (
                  <text
                    x={x + barWidth / 2}
                    y={height + 16}
                    textAnchor='middle'
                    className='fill-muted-foreground text-[10px]'
                  >
                    {shortLabel(point.bucket, granularity)}
                  </text>
                )}
              </g>
            )
          })}
        </svg>
      </div>
    </div>
  )
}
