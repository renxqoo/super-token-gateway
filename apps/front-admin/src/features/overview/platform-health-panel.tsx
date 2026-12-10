import { useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { enterpriseApi, parityApi } from '@/api'
import {
  Activity,
  CheckCircle2,
  Cpu,
  Gauge,
  RefreshCw,
  Server,
  ShieldAlert,
  Zap,
} from 'lucide-react'
import { Cell, Pie, PieChart } from 'recharts'
import { cn } from '@/lib/utils'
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
import {
  formatLatencyMs,
  formatPercent,
  formatTps,
} from '@/features/monitoring/channel-health-format'
import {
  buildChannelHealthDistribution,
  formatCompactCount,
} from './overview-metrics'

function slaBarTone(rate: number | null | undefined): string {
  if (rate === null || rate === undefined || !Number.isFinite(rate)) {
    return 'bg-muted-foreground/30'
  }
  if (rate >= 0.95) return 'bg-emerald-500'
  if (rate >= 0.8) return 'bg-amber-500'
  return 'bg-destructive'
}

export function PlatformHealthPanel() {
  const gatewayHealth = useQuery({
    queryKey: ['gateway-health'],
    queryFn: parityApi.getGatewayHealth,
    refetchInterval: 30_000,
  })
  const health = useQuery({
    queryKey: ['channel-health-summary', '1h'],
    queryFn: () => parityApi.getChannelHealthSummary({ window: '1h' }),
    refetchInterval: 30_000,
  })
  const sync = useQuery({
    queryKey: ['organization-sync'],
    queryFn: enterpriseApi.getOrganizationSync,
  })

  return (
    <div className='grid gap-4 lg:grid-cols-12'>
      <Card className='lg:col-span-5'>
        <CardHeader className='pb-2'>
          <div className='flex items-center justify-between gap-2'>
            <CardTitle className='flex items-center gap-2 text-base'>
              <Activity className='size-4 text-chart-1' />
              <span>渠道运行态势</span>
            </CardTitle>
            <Badge variant='outline' className='font-mono text-[11px]'>
              近 1 小时
            </Badge>
          </div>
          <CardDescription>全网路由渠道实时状态分布</CardDescription>
        </CardHeader>
        <CardContent>
          <QueryContent query={health}>
            {(summary) => {
              const dist = buildChannelHealthDistribution(summary)
              const chartConfig: ChartConfig = Object.fromEntries(
                dist.slices.map((slice) => [
                  slice.key,
                  { label: slice.label, color: slice.color },
                ])
              )
              const pieData =
                dist.slices.length > 0
                  ? dist.slices
                  : [
                      {
                        key: 'empty',
                        label: '无渠道',
                        count: 1,
                        color: 'var(--muted)',
                      },
                    ]
              return (
                <div className='flex flex-col items-center gap-5 sm:flex-row'>
                  <div className='relative flex h-[152px] w-[152px] shrink-0 items-center justify-center'>
                    <ChartContainer
                      config={chartConfig}
                      className='aspect-square h-[152px] w-[152px]'
                      style={{ width: 152, height: 152 }}
                      role='img'
                      aria-label='渠道健康状态分布图'
                    >
                      <PieChart>
                        {dist.slices.length > 0 && (
                          <ChartTooltip
                            content={
                              <ChartTooltipContent
                                nameKey='label'
                                formatter={(value, name) => (
                                  <div className='flex flex-1 items-center justify-between gap-4'>
                                    <span className='text-muted-foreground'>
                                      {String(name)}
                                    </span>
                                    <span className='font-mono font-semibold tabular-nums'>
                                      {String(value)} 个
                                    </span>
                                  </div>
                                )}
                              />
                            }
                          />
                        )}
                        <Pie
                          data={pieData}
                          dataKey='count'
                          nameKey='label'
                          cx='50%'
                          cy='50%'
                          innerRadius={48}
                          outerRadius={68}
                          paddingAngle={dist.slices.length > 1 ? 2 : 0}
                          cornerRadius={4}
                          strokeWidth={0}
                          isAnimationActive={false}
                        >
                          {pieData.map((entry) => (
                            <Cell key={entry.key} fill={entry.color} />
                          ))}
                        </Pie>
                      </PieChart>
                    </ChartContainer>
                    <div className='pointer-events-none absolute inset-0 flex flex-col items-center justify-center text-center'>
                      <span className='font-mono text-lg font-bold tabular-nums'>
                        {dist.healthyRate === null
                          ? `${dist.totalChannels}`
                          : `${dist.healthyRate.toFixed(0)}%`}
                      </span>
                      <span className='text-[11px] text-muted-foreground'>
                        {dist.healthyRate === null ? '总渠道' : '健康率'}
                      </span>
                    </div>
                  </div>

                  <div className='flex min-w-0 flex-1 flex-col justify-between gap-3 self-stretch'>
                    <div className='flex items-baseline justify-between gap-2 rounded-lg bg-muted/50 px-3 py-2'>
                      <span className='text-xs text-muted-foreground'>
                        未正常运行的渠道
                      </span>
                      <span
                        className={cn(
                          'text-xl font-bold tabular-nums',
                          dist.unhealthyCount > 0
                            ? 'text-destructive'
                            : 'text-emerald-600 dark:text-emerald-400'
                        )}
                      >
                        {dist.unhealthyCount}
                      </span>
                    </div>

                    <div className='grid grid-cols-2 gap-x-3 gap-y-1.5 text-xs'>
                      {dist.slices.map((slice) => (
                        <div
                          key={slice.key}
                          className='flex items-center justify-between gap-1.5'
                        >
                          <span className='flex min-w-0 items-center gap-1.5 text-muted-foreground'>
                            <span
                              className='size-2 shrink-0 rounded-full'
                              style={{ backgroundColor: slice.color }}
                            />
                            <span className='truncate'>{slice.label}</span>
                          </span>
                          <span className='font-mono font-medium tabular-nums'>
                            {slice.count}
                          </span>
                        </div>
                      ))}
                      {dist.slices.length === 0 && (
                        <span className='col-span-2 text-muted-foreground'>
                          暂未配置上游渠道
                        </span>
                      )}
                    </div>

                    <div className='border-t pt-2 text-xs text-muted-foreground'>
                      <Link
                        to='/ops/health'
                        className='underline underline-offset-4 transition-colors hover:text-foreground'
                      >
                        {dist.breakdownLabels.length > 0
                          ? `${dist.breakdownLabels.join(' · ')} · `
                          : ''}
                        {`共 ${dist.totalChannels} 个渠道，查看详情`}
                      </Link>
                    </div>
                  </div>
                </div>
              )
            }}
          </QueryContent>
        </CardContent>
      </Card>

      <Card className='lg:col-span-7'>
        <CardHeader className='pb-2'>
          <div className='flex items-center justify-between gap-2'>
            <CardTitle className='flex items-center gap-2 text-base'>
              <Server className='size-4 text-chart-2' />
              <span>网关脉搏与全网 SLA</span>
            </CardTitle>
            <Link
              to='/ops/health'
              className='text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground'
            >
              进入运维监控
            </Link>
          </div>
          <CardDescription>
            核心节点健康、配置同步队列及近 1 小时交付质量
          </CardDescription>
        </CardHeader>
        <CardContent className='space-y-4'>
          <div className='grid gap-3 sm:grid-cols-3'>
            <QueryContent query={gatewayHealth}>
              {(gw) => {
                const ok = gw.ok !== false
                const redisOk = gw.redis_connected !== false
                return (
                  <div className='rounded-lg border bg-muted/30 px-3 py-2.5'>
                    <div className='flex items-center justify-between text-xs text-muted-foreground'>
                      <span>网关运行状态</span>
                      <span
                        className={cn(
                          'size-2 rounded-full',
                          ok ? 'bg-emerald-500' : 'bg-destructive'
                        )}
                      />
                    </div>
                    <div className='mt-1 flex items-baseline gap-2'>
                      <span
                        className={cn(
                          'text-lg font-semibold',
                          ok
                            ? 'text-emerald-600 dark:text-emerald-400'
                            : 'text-destructive'
                        )}
                      >
                        {ok ? '正常' : '异常'}
                      </span>
                      <span className='font-mono text-[11px] text-muted-foreground'>
                        #{String(gw.config_epoch ?? gw.epoch ?? '—')}
                      </span>
                    </div>
                    <p className='mt-0.5 text-[11px] text-muted-foreground'>
                      Redis {redisOk ? '已连接' : '未连接'}
                    </p>
                  </div>
                )
              }}
            </QueryContent>

            <QueryContent query={sync}>
              {({ pending }) => (
                <div className='rounded-lg border bg-muted/30 px-3 py-2.5'>
                  <div className='flex items-center justify-between text-xs text-muted-foreground'>
                    <span>待同步到网关的组织</span>
                    <RefreshCw
                      className={cn(
                        'size-3.5',
                        pending > 0 ? 'text-amber-500' : 'text-muted-foreground'
                      )}
                    />
                  </div>
                  <div className='mt-1 text-lg font-semibold tabular-nums'>
                    {pending}
                  </div>
                  <Link
                    to='/ops/health'
                    search={{ tab: 'sync' } as never}
                    className='mt-0.5 inline-block text-[11px] text-muted-foreground underline underline-offset-4 hover:text-foreground'
                  >
                    查看同步状态
                  </Link>
                </div>
              )}
            </QueryContent>

            <QueryContent query={health}>
              {(summary) => {
                const overall = summary.overall
                return (
                  <div className='rounded-lg border bg-muted/30 px-3 py-2.5'>
                    <div className='flex items-center justify-between text-xs text-muted-foreground'>
                      <span>近 1h 调度尝试</span>
                      <Zap className='size-3.5 text-chart-1' />
                    </div>
                    <div className='mt-1 font-mono text-lg font-semibold tabular-nums'>
                      {formatCompactCount(overall?.attempts_total ?? 0)}
                    </div>
                    <p className='mt-0.5 text-[11px] text-muted-foreground'>
                      故障切换 {overall?.failover_out_total ?? 0} 次
                    </p>
                  </div>
                )
              }}
            </QueryContent>
          </div>

          <QueryContent query={health}>
            {(summary) => {
              const overall = summary.overall
              const dist = buildChannelHealthDistribution(summary)
              const completePct =
                overall?.complete_rate != null
                  ? Math.min(100, Math.max(0, overall.complete_rate * 100))
                  : 0
              const cachePct =
                overall?.cache_hit_rate != null
                  ? Math.min(100, Math.max(0, overall.cache_hit_rate * 100))
                  : 0
              const p50 = overall?.p50_ttft_ms
              const p95 = overall?.p95_ttft_ms
              const p50Ratio =
                p50 != null && p95 != null && p95 > 0
                  ? Math.min(100, Math.max(8, (p50 / p95) * 100))
                  : 0

              return (
                <div className='space-y-3 rounded-lg border bg-card/60 p-3.5'>
                  {(overall?.attempts_total ?? 0) === 0 ? (
                    <div className='flex flex-wrap items-center justify-between gap-2 py-2 text-xs text-muted-foreground'>
                      <span className='inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400'>
                        <CheckCircle2 className='size-3.5' />近 1
                        小时无上游调度流量，渠道待命正常
                      </span>
                      <span className='font-mono'>SLA 等待新样本</span>
                    </div>
                  ) : (
                    <>
                      <div className='grid gap-4 sm:grid-cols-3'>
                        <div className='space-y-1.5'>
                          <div className='flex items-center justify-between text-xs'>
                            <span className='flex items-center gap-1 text-muted-foreground'>
                              <Gauge className='size-3' />
                              交付完成率
                            </span>
                            <span className='font-mono font-semibold tabular-nums'>
                              {formatPercent(overall?.complete_rate)}
                            </span>
                          </div>
                          <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                            <div
                              className={cn(
                                'h-full rounded-full transition-all',
                                slaBarTone(overall?.complete_rate)
                              )}
                              style={{ width: `${completePct}%` }}
                            />
                          </div>
                        </div>

                        <div className='space-y-1.5'>
                          <div className='flex items-center justify-between text-xs'>
                            <span className='flex items-center gap-1 text-muted-foreground'>
                              <Cpu className='size-3' />
                              KV 缓存命中
                            </span>
                            <span className='font-mono font-semibold tabular-nums'>
                              {formatPercent(overall?.cache_hit_rate)}
                            </span>
                          </div>
                          <div className='h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                            <div
                              className='h-full rounded-full bg-chart-2 transition-all'
                              style={{ width: `${cachePct}%` }}
                            />
                          </div>
                        </div>

                        <div className='space-y-1.5'>
                          <div className='flex items-center justify-between text-xs'>
                            <span className='text-muted-foreground'>
                              P50 / P95 首字
                            </span>
                            <span className='font-mono font-semibold tabular-nums'>
                              {formatLatencyMs(p50)} / {formatLatencyMs(p95)}
                            </span>
                          </div>
                          <div className='relative h-1.5 w-full overflow-hidden rounded-full bg-muted'>
                            {p95 != null && p95 > 0 && (
                              <>
                                <div
                                  className='h-full rounded-full bg-chart-1/35'
                                  style={{ width: '100%' }}
                                />
                                <div
                                  className='absolute inset-y-0 left-0 rounded-full bg-chart-1'
                                  style={{ width: `${p50Ratio}%` }}
                                />
                              </>
                            )}
                          </div>
                        </div>
                      </div>

                      <div className='flex flex-wrap items-center justify-between gap-2 border-t pt-2.5 text-xs'>
                        {dist.topFailures.length === 0 ? (
                          <span className='inline-flex items-center gap-1.5 text-emerald-600 dark:text-emerald-400'>
                            <CheckCircle2 className='size-3.5' />近 1
                            小时零上游异常记录
                          </span>
                        ) : (
                          <div className='flex flex-wrap items-center gap-1.5'>
                            <span className='inline-flex items-center gap-1 text-muted-foreground'>
                              <ShieldAlert className='size-3.5 text-amber-500' />
                              主要异常：
                            </span>
                            {dist.topFailures.slice(0, 4).map((failure) => (
                              <Badge
                                key={failure.key}
                                variant={
                                  failure.isClient ? 'secondary' : 'outline'
                                }
                                className={cn(
                                  'px-1.5 py-0 font-mono text-[11px] tabular-nums',
                                  !failure.isClient &&
                                    'border-destructive/30 text-destructive'
                                )}
                              >
                                {failure.label} {failure.count}
                              </Badge>
                            ))}
                          </div>
                        )}
                        {overall?.avg_tps != null && overall.avg_tps > 0 && (
                          <span className='font-mono text-[11px] text-muted-foreground tabular-nums'>
                            平均吐字 {formatTps(overall.avg_tps)}
                          </span>
                        )}
                      </div>
                    </>
                  )}
                </div>
              )
            }}
          </QueryContent>
        </CardContent>
      </Card>
    </div>
  )
}
