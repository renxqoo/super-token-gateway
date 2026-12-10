import { useMemo } from 'react'
import { type UseQueryResult } from '@tanstack/react-query'
import { Layers } from 'lucide-react'
import { Cell, Pie, PieChart } from 'recharts'
import { type AdminTimeseriesPoint } from '@/api/parity'
import { billingUnitLabel } from '@/lib/money'
import { Badge } from '@/components/ui/badge'
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from '@/components/ui/card'
import {
  type ChartConfig,
  ChartContainer,
  ChartTooltip,
  ChartTooltipContent,
} from '@/components/ui/chart'
import { QueryContent } from '@/components/page/query-content'
import { buildTokenMix, formatCompactCount } from './overview-metrics'

function TokenMixBody({ items }: { items: AdminTimeseriesPoint[] }) {
  const mix = useMemo(() => buildTokenMix(items), [items])

  const chartConfig: ChartConfig = useMemo(
    () =>
      Object.fromEntries(
        mix.slices.map((slice) => [
          slice.key,
          { label: slice.label, color: slice.color },
        ])
      ),
    [mix.slices]
  )

  if (mix.totalTokens === 0n) {
    return (
      <div className='flex flex-1 flex-col items-center justify-center rounded-lg border border-dashed py-10 text-center text-sm text-muted-foreground'>
        所选范围内暂无 Token 用量记录
      </div>
    )
  }

  return (
    <>
      <div className='relative mx-auto flex h-[184px] w-[184px] items-center justify-center'>
        <ChartContainer
          config={chartConfig}
          className='aspect-square h-[184px] w-[184px]'
          style={{ width: 184, height: 184 }}
          role='img'
          aria-label='Token 构成环形图'
        >
          <PieChart>
            <ChartTooltip
              content={
                <ChartTooltipContent
                  nameKey='label'
                  formatter={(_value, name, item) => {
                    const tokens = item.payload?.tokens as bigint | undefined
                    const sharePct = item.payload?.sharePct as
                      number | undefined
                    return (
                      <div className='flex flex-1 items-center justify-between gap-4'>
                        <span className='text-muted-foreground'>
                          {String(name)}
                        </span>
                        <span className='font-mono font-semibold tabular-nums'>
                          {tokens !== undefined
                            ? tokens.toLocaleString('zh-CN')
                            : '0'}
                          {sharePct !== undefined
                            ? ` (${sharePct.toFixed(1)}%)`
                            : ''}
                        </span>
                      </div>
                    )
                  }}
                />
              }
            />
            <Pie
              data={mix.slices}
              dataKey='value'
              nameKey='label'
              cx='50%'
              cy='50%'
              innerRadius={58}
              outerRadius={82}
              paddingAngle={mix.slices.length > 1 ? 2.5 : 0}
              cornerRadius={5}
              strokeWidth={0}
              isAnimationActive={false}
            >
              {mix.slices.map((slice) => (
                <Cell key={slice.key} fill={slice.color} />
              ))}
            </Pie>
          </PieChart>
        </ChartContainer>
        <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center'>
          <span className='font-mono text-lg font-bold tabular-nums'>
            {formatCompactCount(mix.totalTokens)}
          </span>
          <span className='text-[11px] text-muted-foreground'>总 Token</span>
        </div>
      </div>

      <div className='space-y-2'>
        {mix.slices.map((slice) => (
          <div
            key={slice.key}
            className='flex items-center justify-between gap-2 text-xs'
          >
            <span className='flex items-center gap-2 text-muted-foreground'>
              <span
                className='size-2.5 shrink-0 rounded-[3px]'
                style={{ backgroundColor: slice.color }}
              />
              <span>{slice.label}</span>
            </span>
            <span className='font-mono tabular-nums'>
              <strong className='font-medium text-foreground'>
                {formatCompactCount(slice.tokens)}
              </strong>
              <span className='ms-1.5 text-muted-foreground'>
                {slice.sharePct.toFixed(1)}%
              </span>
            </span>
          </div>
        ))}
      </div>

      <div className='space-y-2.5 rounded-lg bg-muted/40 p-3'>
        <div className='space-y-1'>
          <div className='flex items-center justify-between text-xs'>
            <span className='text-muted-foreground'>输入缓存命中率</span>
            <span className='font-mono font-semibold text-chart-2 tabular-nums'>
              {mix.cacheHitRate === null
                ? '—'
                : `${mix.cacheHitRate.toFixed(1)}%`}
            </span>
          </div>
          <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
            <div
              className='h-full rounded-full bg-chart-2 transition-all'
              style={{
                width: `${Math.min(100, Math.max(0, mix.cacheHitRate ?? 0))}%`,
              }}
            />
          </div>
        </div>

        <div className='flex flex-wrap items-center justify-between gap-2 text-[11px] text-muted-foreground'>
          <span>
            输出 / 输入比：
            <strong className='font-mono text-foreground'>
              {mix.outputToInputRatio === null
                ? '—'
                : `${mix.outputToInputRatio.toFixed(2)}x`}
            </strong>
          </span>
          {mix.reasoningTokens > 0n && mix.reasoningShareOfOutput !== null && (
            <span>
              推理占输出：
              <strong className='font-mono text-foreground'>
                {mix.reasoningShareOfOutput.toFixed(1)}%
              </strong>
            </span>
          )}
        </div>
      </div>
    </>
  )
}

export function TokenMixCard({
  query,
  currencyFilter,
}: {
  query: UseQueryResult<{ granularity: string; items: AdminTimeseriesPoint[] }>
  currencyFilter?: string
}) {
  return (
    <Card className='flex h-full flex-col'>
      <CardHeader className='pb-2'>
        <div className='flex items-center justify-between gap-2'>
          <CardTitle className='flex items-center gap-2 text-base'>
            <Layers className='size-4 text-chart-2' />
            <span>Token 结构与缓存效率</span>
          </CardTitle>
          {currencyFilter && (
            <Badge variant='secondary' className='font-mono text-[11px]'>
              {billingUnitLabel(currencyFilter)}
            </Badge>
          )}
        </div>
        <CardDescription>
          按常规输入、缓存与输出拆解，推理 Token 归属输出内统计
        </CardDescription>
      </CardHeader>
      <CardContent className='flex flex-1 flex-col justify-between gap-4'>
        <QueryContent query={query}>
          {({ items }) => {
            const scoped = currencyFilter
              ? items.filter((item) => item.currency === currencyFilter)
              : items
            return <TokenMixBody items={scoped} />
          }}
        </QueryContent>
      </CardContent>
    </Card>
  )
}
