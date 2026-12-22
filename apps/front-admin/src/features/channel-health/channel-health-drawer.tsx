import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { channelHealthApi } from '@/api'
import {
  type ChannelHealthGranularity,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { CopyableText } from '@/components/display/copyable-text'
import { DetailList } from '@/components/display/detail-list'
import { DetailSheet } from '@/components/display/detail-sheet'
import { JsonView } from '@/components/display/json-view'
import { StatusBadge } from '@/components/display/status-badge'
import { QueryContent } from '@/components/page/query-content'
import { ChannelHealthTimeseriesCharts } from './channel-health-charts'
import {
  describeChannelRuntimeDetail,
  formatBalanceSummary,
  formatDurationMs,
  formatLatencyMs,
  formatPercent,
  formatSubsidyLossByCurrency,
  healthEventTypeLabel,
} from './channel-health-format'
import { ChannelHealthBarcodeStrip } from './channel-health-status-board'

type ChannelHealthDrawerProps = {
  channel: ChannelHealthSummaryItem | null
  window: ChannelHealthWindow
  model?: string
  probePending: boolean
  resetPending: boolean
  onProbe: (channel: ChannelHealthSummaryItem) => void
  onReset: (channel: ChannelHealthSummaryItem) => void
  onOpenOverride: (channel: ChannelHealthSummaryItem) => void
  onClose: () => void
}

export function ChannelHealthDrawer({
  channel,
  window,
  model,
  probePending,
  resetPending,
  onProbe,
  onReset,
  onOpenOverride,
  onClose,
}: ChannelHealthDrawerProps) {
  const granularity: ChannelHealthGranularity =
    window === '7d' || window === '24h' ? 'hour' : 'minute'

  const timeseriesQuery = useQuery({
    queryKey: [
      'admin-channel-health-timeseries',
      channel?.channel_id,
      window,
      granularity,
      model,
    ],
    queryFn: () =>
      channelHealthApi.getTimeseries({
        channel_id: channel!.channel_id,
        window,
        granularity,
        ...(model ? { model } : {}),
      }),
    enabled: channel !== null,
    retry: false,
  })

  const eventsQuery = useInfiniteQuery({
    queryKey: ['admin-channel-health-drawer-events', channel?.channel_id],
    initialPageParam: null as KeysetCursor | null,
    queryFn: ({ pageParam }) =>
      channelHealthApi.listEvents({
        channel_id: channel!.channel_id,
        limit: 50,
        ...(pageParam
          ? {
              before_created_at: pageParam.before_created_at,
              before_id: pageParam.before_id,
            }
          : {}),
      }),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: channel !== null,
    retry: false,
  })

  const balanceText = channel
    ? formatBalanceSummary(channel.upstream_balance_snapshot)
    : null
  const attemptsTotal = channel
    ? (channel.attempts_total ?? channel.metrics.request_count)
    : 0
  const failuresTotal = channel
    ? (channel.channel_failures_total ?? channel.metrics.error_count)
    : 0
  const completeRate = channel
    ? channel.complete_rate !== undefined
      ? channel.complete_rate
      : attemptsTotal > 0
        ? (attemptsTotal - failuresTotal) / attemptsTotal
        : null
    : null

  return (
    <DetailSheet
      open={channel !== null}
      title={channel ? `渠道健康详情：${channel.channel_name}` : '渠道健康详情'}
      onClose={onClose}
    >
      {channel && (
        <div className='space-y-6'>
          <div className='flex flex-wrap gap-2'>
            <Button
              size='sm'
              disabled={probePending}
              onClick={() => onProbe(channel)}
            >
              {probePending ? '探测中…' : '检查连通性'}
            </Button>
            <Button
              size='sm'
              variant='outline'
              onClick={() => onOpenOverride(channel)}
            >
              人工排空 / 降权
            </Button>
            <Button
              size='sm'
              variant='outline'
              disabled={resetPending}
              onClick={() => onReset(channel)}
            >
              {resetPending ? '重置中…' : '解除熔断'}
            </Button>
            <Button size='sm' variant='outline' asChild>
              <Link to='/request-logs'>查看请求日志</Link>
            </Button>
            <Button size='sm' variant='outline' asChild>
              <Link to='/channels'>查看渠道配置</Link>
            </Button>
          </div>

          <DetailList
            items={[
              {
                label: '渠道 ID',
                value: <CopyableText value={channel.channel_id} />,
              },
              {
                label: '供应商预设 / 路由权重',
                value: `${channel.provider_preset} · P${channel.priority} / W${channel.weight}`,
              },
              {
                label: '实时状态',
                value: (
                  <StatusBadge
                    domain='channelHealthStatus'
                    value={channel.status}
                  />
                ),
              },
              {
                label: '状态说明',
                value: describeChannelRuntimeDetail(channel),
              },
              {
                label: '密钥池健康',
                value: `${channel.keys.healthy} 健康 / ${channel.keys.enabled} 启用 / ${channel.keys.total} 总计${channel.keys.cooled > 0 ? `（${channel.keys.cooled} 冷却中）` : ''}`,
              },
              ...(balanceText
                ? [
                    {
                      label: '上游账户余额',
                      value: `${balanceText}${channel.upstream_balance_snapshot?.checked_at ? ` · ${formatDateTime(channel.upstream_balance_snapshot.checked_at)}` : ''}`,
                    },
                  ]
                : []),
              {
                label: '窗口完成率 / 样本',
                value: `${formatPercent(completeRate)}（${attemptsTotal} 次尝试 / ${failuresTotal} 次失败）`,
              },
              {
                label: 'P50 / P95 首字延迟',
                value: `${formatLatencyMs(channel.p50_ttft_ms ?? channel.metrics.avg_ttft_ms)} / ${formatLatencyMs(channel.p95_ttft_ms)}`,
              },
              {
                label: '延迟分布（P50 / P95 / P99）',
                value: `${formatLatencyMs(channel.p50_latency_ms ?? channel.metrics.avg_latency_ms)} / ${formatLatencyMs(channel.p95_latency_ms)} / ${formatLatencyMs(channel.p99_latency_ms)}`,
              },
              {
                label: 'KV 缓存命中率',
                value: formatPercent(channel.cache_hit_rate),
              },
              {
                label: '429 限流 / 自动切出',
                value: `${channel.rate_limited_429 ?? 0} / ${channel.failover_out_total ?? 0}`,
              },
              {
                label: '累计补贴亏损',
                value: formatSubsidyLossByCurrency(
                  channel.subsidy_loss_by_currency
                ),
              },
            ]}
          />

          {channel.timeline && channel.timeline.length > 0 && (
            <div className='space-y-1.5 rounded-lg border bg-card p-3'>
              <div className='flex items-center justify-between text-xs'>
                <span className='font-medium text-foreground'>
                  窗口红绿健康时间条
                </span>
                <span className='text-[11px] text-muted-foreground'>
                  悬停细条查看该时间片明细
                </span>
              </div>
              <ChannelHealthBarcodeStrip
                slots={channel.timeline}
                window={window}
                tall
              />
            </div>
          )}

          <Tabs defaultValue='trends'>
            <TabsList>
              <TabsTrigger value='trends'>趋势与异常分布</TabsTrigger>
              <TabsTrigger value='events'>状态与探测事件</TabsTrigger>
              <TabsTrigger value='keys'>
                密钥池明细 ({channel.key_details?.length ?? channel.keys.total})
              </TabsTrigger>
            </TabsList>

            <TabsContent value='trends' className='pt-4'>
              <QueryContent query={timeseriesQuery}>
                {(res) => (
                  <ChannelHealthTimeseriesCharts
                    items={res.items}
                    granularity={res.granularity ?? res.bucket}
                    summaryFailures={channel.failures}
                  />
                )}
              </QueryContent>
            </TabsContent>

            <TabsContent value='events' className='pt-4'>
              <QueryContent query={eventsQuery}>
                {({ pages }) => {
                  const items = pages.flatMap((page) => page.items)
                  return items.length === 0 ? (
                    <p className='text-sm text-muted-foreground'>
                      暂无该渠道的状态变迁或探测事件。
                    </p>
                  ) : (
                    <div className='space-y-3'>
                      {items.map((ev) => (
                        <div
                          key={ev.id}
                          className='space-y-2 rounded-lg border p-3 text-xs'
                        >
                          <div className='flex flex-wrap items-center justify-between gap-2'>
                            <div className='flex items-center gap-2'>
                              <StatusBadge
                                domain='channelHealthEvent'
                                value={ev.event_type}
                              />
                              <span className='font-medium text-foreground'>
                                {healthEventTypeLabel(ev.event_type)}
                              </span>
                            </div>
                            <span className='font-mono text-muted-foreground'>
                              {formatDateTime(ev.created_at, true)}
                            </span>
                          </div>
                          <div className='text-muted-foreground'>
                            {ev.channel_key_label
                              ? `密钥：${ev.channel_key_label}`
                              : '渠道级事件'}
                            {ev.http_status !== null
                              ? ` · HTTP ${ev.http_status}`
                              : ''}
                            {ev.latency_ms !== null
                              ? ` · ${formatLatencyMs(ev.latency_ms)}`
                              : ''}
                            {ev.error_code ? ` · ${ev.error_code}` : ''}
                          </div>
                          {Object.keys(ev.detail).length > 0 && (
                            <JsonView value={ev.detail} />
                          )}
                        </div>
                      ))}
                      {eventsQuery.hasNextPage && (
                        <Button
                          variant='outline'
                          size='sm'
                          disabled={eventsQuery.isFetchingNextPage}
                          onClick={() => void eventsQuery.fetchNextPage()}
                        >
                          {eventsQuery.isFetchingNextPage
                            ? '加载中…'
                            : '加载更早的事件'}
                        </Button>
                      )}
                    </div>
                  )
                }}
              </QueryContent>
            </TabsContent>

            <TabsContent value='keys' className='pt-4'>
              {!channel.key_details || channel.key_details.length === 0 ? (
                <p className='rounded-md border border-dashed p-4 text-sm text-muted-foreground'>
                  当前渠道下暂无密钥明细。
                </p>
              ) : (
                <div className='space-y-2'>
                  {channel.key_details.map((k) => {
                    const keyState = !k.enabled
                      ? 'DISABLED'
                      : k.cooldown_remaining_ms > 0
                        ? 'COOLDOWN'
                        : 'HEALTHY'
                    return (
                      <div
                        key={k.id}
                        className='flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs'
                      >
                        <div className='space-y-1'>
                          <div className='flex items-center gap-2'>
                            <span className='font-medium text-foreground'>
                              {k.label}
                            </span>
                            <span className='font-mono text-muted-foreground'>
                              {k.secret_hint}
                            </span>
                            <Badge
                              variant='outline'
                              className='font-mono text-[10px]'
                            >
                              W{k.weight}
                            </Badge>
                          </div>
                          {k.last_error_code && (
                            <div className='font-mono text-destructive'>
                              最近错误：{k.last_error_code}（连续失败{' '}
                              {k.consecutive_failures} 次）
                            </div>
                          )}
                        </div>
                        <div className='flex items-center gap-2'>
                          {k.cooldown_remaining_ms > 0 && (
                            <span className='font-mono text-amber-700 dark:text-amber-300'>
                              剩余 {formatDurationMs(k.cooldown_remaining_ms)}
                            </span>
                          )}
                          <StatusBadge domain='keyHealth' value={keyState} />
                        </div>
                      </div>
                    )
                  })}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      )}
    </DetailSheet>
  )
}
