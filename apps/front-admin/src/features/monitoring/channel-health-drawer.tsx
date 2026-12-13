import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { parityApi } from '@/api'
import {
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
  type NodeChannelHealthReport,
  type RouteQuarantine,
} from '@/api/parity'
import { formatDateTime } from '@/lib/datetime'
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
  cooldownTrackLabel,
  describeChannelRuntimeDetail,
  formatConcurrencyLoad,
  formatDurationMs,
  formatLatencyMs,
  formatPercent,
  formatSubsidyLossByCurrency,
  formatTps,
  healthEventTypeLabel,
} from './channel-health-format'
import { ChannelHealthBarcodeStrip } from './channel-health-status-board'

type ChannelHealthDrawerProps = {
  channel: ChannelHealthSummaryItem | null
  window: ChannelHealthWindow
  model?: string
  nodes: NodeChannelHealthReport[]
  probePending: boolean
  resetPending: boolean
  onProbe: (
    channel: ChannelHealthSummaryItem,
    quarantine?: RouteQuarantine
  ) => void
  onReset: (channel: ChannelHealthSummaryItem) => void
  onOpenOverride: (channel: ChannelHealthSummaryItem) => void
  onClose: () => void
}

function verificationStatus(quarantine: RouteQuarantine) {
  if (quarantine.verification_in_progress) return '验证中'
  const retryTime = formatDateTime(
    new Date(quarantine.retry_at_ms).toISOString()
  )
  if (quarantine.can_verify) return `常规验证最早时间 ${retryTime}`
  return `暂不可验证，常规重试时间 ${retryTime}。到期后仍不可用时请检查路由配置和验证样本`
}

export function ChannelHealthDrawer({
  channel,
  window,
  model,
  nodes,
  probePending,
  resetPending,
  onProbe,
  onReset,
  onOpenOverride,
  onClose,
}: ChannelHealthDrawerProps) {
  const granularity: 'minute' | 'hour' =
    window === '7d' || window === '24h' ? 'hour' : 'minute'

  const timeseriesQuery = useQuery({
    queryKey: [
      'channel-health-timeseries',
      channel?.channel_id,
      window,
      granularity,
      model,
    ],
    queryFn: () =>
      parityApi.getChannelHealthTimeseries({
        channel_id: channel!.channel_id,
        window,
        granularity,
        ...(model ? { model } : {}),
      }),
    enabled: channel !== null,
  })

  const eventsQuery = useInfiniteQuery({
    queryKey: ['channel-health-events', channel?.channel_id],
    initialPageParam: null as {
      before_occurred_at: string
      before_id: string
    } | null,
    queryFn: ({ pageParam }) =>
      parityApi.getChannelHealthEvents({
        channel_id: channel!.channel_id,
        limit: 50,
        ...pageParam,
      }),
    getNextPageParam: (page) => page.next_cursor ?? undefined,
    enabled: channel !== null,
  })

  const nodeRows = channel
    ? nodes.map((node) => ({
        node_id: node.node_id,
        updated_at_ms: node.updated_at_ms,
        health: node.channels.find(
          (entry) => entry.channel_id === channel.channel_id
        ),
      }))
    : []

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
              检查连通性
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
              重置软故障
            </Button>
            <Button size='sm' variant='outline' asChild>
              <Link
                to='/ops/requests'
                search={{ failed_channel_id: channel.channel_id } as never}
              >
                查看渠道失败尝试
              </Link>
            </Button>
            <Button size='sm' variant='outline' asChild>
              <Link to='/channels' search={{ search: channel.channel_name }}>
                查看渠道配置
              </Link>
            </Button>
          </div>
          {channel.route_quarantines?.length ? (
            <div className='space-y-2'>
              <h3 className='text-sm font-medium'>待验证的路由</h3>
              {channel.route_quarantines.map((quarantine) => (
                <div
                  key={`${quarantine.route_id}:${quarantine.operation}:${quarantine.reason}:${quarantine.scope}`}
                  className='flex flex-wrap items-center justify-between gap-2 rounded-md border p-3'
                >
                  <div className='text-sm'>
                    <div>
                      {quarantine.model} · {quarantine.operation}
                    </div>
                    <div className='text-muted-foreground'>
                      {quarantine.scope === 'account'
                        ? '上游账户隔离'
                        : quarantine.scope === 'channel'
                          ? '渠道隔离'
                          : '路由隔离'}
                      {' · '}
                      {quarantine.reason === 'upstream_quota_depleted'
                        ? '上游额度耗尽'
                        : quarantine.reason === 'auth_error'
                          ? '上游鉴权失败'
                          : '上游模型不可用'}
                      {' · '}
                      {verificationStatus(quarantine)}
                    </div>
                  </div>
                  {quarantine.can_verify && (
                    <Button
                      size='sm'
                      variant='outline'
                      disabled={
                        probePending || quarantine.verification_in_progress
                      }
                      onClick={() => onProbe(channel, quarantine)}
                    >
                      运行推理验证
                    </Button>
                  )}
                </div>
              ))}
            </div>
          ) : null}

          <DetailList
            items={[
              {
                label: '渠道 ID',
                value: <CopyableText value={channel.channel_id} />,
              },
              { label: '适配器', value: channel.adapter_name },
              {
                label: '有效状态',
                value: (
                  <StatusBadge
                    domain='channelHealth'
                    value={channel.effective_status}
                  />
                ),
              },
              {
                label: '实时状态说明',
                value: describeChannelRuntimeDetail(channel),
              },
              ...(channel.supplier_funding_cooldowns?.length
                ? [
                    {
                      label: '供应商账户资金冷却',
                      value: channel.supplier_funding_cooldowns
                        .map(
                          ({ currency, minimum_atoms, expires_at_epoch_ms }) =>
                            `${currency} ≥ ${minimum_atoms} atoms，到期 ${formatDateTime(new Date(expires_at_epoch_ms).toISOString(), true)}`
                        )
                        .join(' · '),
                    },
                  ]
                : []),
              {
                label: '实时并发负载',
                value: formatConcurrencyLoad(
                  channel.in_flight,
                  channel.concurrency_utilization
                ),
              },
              {
                label: '窗口完成率 / 60s',
                value: `${formatPercent(channel.complete_rate)} / ${formatPercent(channel.complete_rate_60s)}`,
              },
              {
                label: 'P50 / P95 首字',
                value: `${formatLatencyMs(channel.p50_ttft_ms)} / ${formatLatencyMs(channel.p95_ttft_ms)}`,
              },
              {
                label: '实时滚动延迟（P50 / P95 / P99）',
                value: `${formatLatencyMs(channel.latency_p50_ms)} / ${formatLatencyMs(channel.latency_p95_ms)} / ${formatLatencyMs(channel.latency_p99_ms)}`,
              },
              {
                label: '输出速率 / 缓存命中',
                value: `${formatTps(channel.avg_tps ?? channel.ewma_tokens_per_sec)} / ${formatPercent(channel.cache_hit_rate)}`,
              },
              {
                label: '实时吞吐下界（P50 / P90）',
                value: `${formatTps(channel.tps_p50)} / ${formatTps(channel.tps_p90)}`,
              },
              {
                label: '连续失败 / 退避级别',
                value: `${channel.consecutive_failures} / L${channel.backoff_level}`,
              },
              {
                label: '切出 / 切入成功',
                value: `${channel.failover_out_total} / ${channel.failover_in_success_total}`,
              },
              {
                label: '缓存原地重试',
                value: channel.in_place_cache_retries,
              },
              {
                label: 'UNKNOWN 重试拦截',
                value: channel.ambiguous_retry_blocked,
              },
              {
                label: '毛利保护拦截',
                value: channel.margin_guard_blocked,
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
              <TabsTrigger value='nodes'>多节点实时视图</TabsTrigger>
            </TabsList>

            <TabsContent value='trends' className='pt-4'>
              <QueryContent query={timeseriesQuery}>
                {(res) => (
                  <ChannelHealthTimeseriesCharts
                    items={res.items}
                    granularity={res.granularity}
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
                                domain='healthEventSeverity'
                                value={ev.severity}
                              />
                              <span className='font-medium text-foreground'>
                                {healthEventTypeLabel(ev.event_type)}
                              </span>
                            </div>
                            <span className='font-mono text-muted-foreground'>
                              {formatDateTime(ev.occurred_at, true)}
                            </span>
                          </div>
                          <div className='text-muted-foreground'>
                            节点：{ev.node_id}
                            {ev.model ? ` · 模型：${ev.model}` : ''}
                            {ev.reason ? ` · 原因：${ev.reason}` : ''}
                          </div>
                          {Object.keys(ev.detail).length > 0 && (
                            <JsonView value={ev.detail} />
                          )}
                        </div>
                      ))}
                      {eventsQuery.hasNextPage && (
                        <Button
                          variant='outline'
                          disabled={eventsQuery.isFetchingNextPage}
                          onClick={() => void eventsQuery.fetchNextPage()}
                        >
                          加载更早的事件
                        </Button>
                      )}
                    </div>
                  )
                }}
              </QueryContent>
            </TabsContent>

            <TabsContent value='nodes' className='pt-4'>
              {nodeRows.length === 0 ? (
                <p className='rounded-md border border-dashed p-4 text-sm text-muted-foreground'>
                  当前为单机模式或未启用 Redis
                  集群健康汇总，上方展示的即为本机实时状态。启用多节点 Redis
                  后，此处将按节点展示各 Gateway 实例的熔断、冷却与 EWMA 状态。
                </p>
              ) : (
                <div className='space-y-2'>
                  {nodeRows.map(({ node_id, updated_at_ms, health }) => (
                    <div
                      key={node_id}
                      className='flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-xs'
                    >
                      <div className='space-y-1'>
                        <div className='font-mono font-medium text-foreground'>
                          {node_id}
                        </div>
                        <div className='text-muted-foreground'>
                          上报时间：
                          {formatDateTime(
                            new Date(updated_at_ms).toISOString(),
                            true
                          )}
                        </div>
                      </div>
                      <div className='flex flex-wrap items-center gap-3'>
                        <StatusBadge
                          domain='channelHealth'
                          value={health?.state ?? 'CLOSED'}
                        />
                        {health && (health.open_remaining_ms ?? 0) > 0 && (
                          <span className='text-destructive'>
                            熔断 {formatDurationMs(health.open_remaining_ms)}
                          </span>
                        )}
                        {health && (health.cooldown_remaining_ms ?? 0) > 0 && (
                          <span className='text-amber-700 dark:text-amber-300'>
                            {cooldownTrackLabel(health.cooldown_reason)}{' '}
                            {formatDurationMs(health.cooldown_remaining_ms)}
                          </span>
                        )}
                        <span className='font-mono text-muted-foreground'>
                          EWMA {formatLatencyMs(health?.ewma_latency_ms)} · P99{' '}
                          {formatLatencyMs(health?.latency_p99_ms)} ·{' '}
                          {formatTps(health?.ewma_tokens_per_sec)} (P90{' '}
                          {formatTps(health?.tps_p90)})
                        </span>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </TabsContent>
          </Tabs>
        </div>
      )}
    </DetailSheet>
  )
}
