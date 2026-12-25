import { useInfiniteQuery, useQuery } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { channelHealthApi } from '@/api'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@gateway/console-ui/ui/tabs'
import {
  Activity,
  ExternalLink,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react'
import {
  type ChannelHealthGranularity,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { StatusBadge } from '@/components/display/status-badge'
import { ChannelHealthTimeseriesCharts } from './channel-health-charts'
import {
  describeChannelRuntimeDetail,
  formatBalanceSummary,
  formatCount,
  formatDurationMs,
  formatLatencyMs,
  formatPercent,
  formatStatusSlotRange,
  formatSubsidyLossByCurrency,
  healthEventTypeLabel,
  resolveEffectiveChannelStatus,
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

function rateToneClass(rate: number | null): string {
  if (rate === null) return 'text-[var(--text-muted)]'
  if (rate >= 0.95) return 'text-[var(--status-success)]'
  if (rate >= 0.7) return 'text-[var(--status-warning)]'
  return 'text-[var(--status-danger)]'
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
  const subsidyText = channel
    ? formatSubsidyLossByCurrency(channel.subsidy_loss_by_currency)
    : '0.00'
  const hasSubsidyLoss = subsidyText !== '0.00'
  const hasRateLimitOrFailover = Boolean(
    (channel?.rate_limited_429 ?? 0) > 0 ||
    (channel?.failover_out_total ?? 0) > 0
  )
  const timelineRange =
    channel?.timeline && channel.timeline.length > 0
      ? formatStatusSlotRange(
          channel.timeline[0]!.bucket_start,
          channel.timeline[channel.timeline.length - 1]!.bucket_end,
          window
        )
      : null

  return (
    <DetailSheet
      open={channel !== null}
      size='lg'
      title={channel ? `渠道健康详情：${channel.channel_name}` : '渠道健康详情'}
      badge={
        channel ? (
          <StatusBadge
            domain='channelHealthStatus'
            value={resolveEffectiveChannelStatus(channel)}
            dot
          />
        ) : undefined
      }
      description={
        channel
          ? `${channel.provider_preset} · P${channel.priority} / W${channel.weight} · ${describeChannelRuntimeDetail(channel)}`
          : undefined
      }
      headerActions={
        channel ? (
          <>
            <Button
              size='sm'
              variant='outline'
              disabled={probePending}
              onClick={() => onProbe(channel)}
            >
              <Activity className='size-3.5' />
              {probePending ? '探测中…' : '测活'}
            </Button>
            <Button
              size='sm'
              variant='outline'
              disabled={resetPending}
              onClick={() => onReset(channel)}
            >
              <RotateCcw className='size-3.5' />
              {resetPending ? '重置中…' : '解除熔断'}
            </Button>
            <Button
              size='sm'
              variant='soft'
              onClick={() => onOpenOverride(channel)}
            >
              <SlidersHorizontal className='size-3.5' />
              运行时覆盖
            </Button>
            <div className='ms-auto flex items-center gap-3 text-[12px]'>
              <Link
                to='/request-logs'
                className='inline-flex items-center gap-1 font-medium text-[var(--brand-text)] hover:underline'
              >
                请求日志
                <ExternalLink className='size-3' />
              </Link>
              <Link
                to='/channels'
                className='inline-flex items-center gap-1 font-medium text-[var(--brand-text)] hover:underline'
              >
                渠道配置
                <ExternalLink className='size-3' />
              </Link>
            </div>
          </>
        ) : undefined
      }
      onClose={onClose}
    >
      {channel && (
        <div className='space-y-5'>
          <div className='grid grid-cols-2 gap-3 sm:grid-cols-4'>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                完成率
              </div>
              <div
                className={cn(
                  'font-kpi-tabular mt-1 text-[16px] font-bold',
                  rateToneClass(completeRate)
                )}
              >
                {formatPercent(completeRate)}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                密钥池健康
              </div>
              <div className='font-mono-tabular mt-1 text-[15px] font-bold text-[var(--text-primary)]'>
                {channel.keys.healthy}/{channel.keys.enabled} 健康
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                P50 / P95 首字
              </div>
              <div className='font-mono-tabular mt-1 text-[13.5px] font-bold text-[var(--text-primary)]'>
                {formatLatencyMs(
                  channel.p50_ttft_ms ?? channel.metrics.avg_ttft_ms
                )}{' '}
                / {formatLatencyMs(channel.p95_ttft_ms)}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                KV 缓存命中
              </div>
              <div className='font-kpi-tabular mt-1 text-[16px] font-bold text-[var(--brand-text)]'>
                {formatPercent(channel.cache_hit_rate)}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                429 / 切出
              </div>
              <div
                className={cn(
                  'font-mono-tabular mt-1 text-[15px] font-bold',
                  hasRateLimitOrFailover
                    ? 'text-[var(--status-warning)]'
                    : 'text-[var(--text-primary)]'
                )}
              >
                {channel.rate_limited_429 ?? 0} /{' '}
                {channel.failover_out_total ?? 0}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                补贴亏损
              </div>
              <div
                className={cn(
                  'font-mono-tabular mt-1 truncate text-[15px] font-bold',
                  hasSubsidyLoss
                    ? 'text-[var(--status-danger)]'
                    : 'text-[var(--text-primary)]'
                )}
              >
                {subsidyText}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                窗口样本 / 失败
              </div>
              <div className='font-mono-tabular mt-1 text-[14px] font-bold text-[var(--text-primary)]'>
                {formatCount(attemptsTotal)} / {formatCount(failuresTotal)}
              </div>
            </div>
            <div className='token-well p-3'>
              <div className='text-[11.5px] font-medium text-[var(--text-muted)]'>
                {balanceText ? '上游余额' : 'P99 延迟'}
              </div>
              <div className='font-mono-tabular mt-1 truncate text-[14px] font-bold text-[var(--text-primary)]'>
                {balanceText ??
                  formatLatencyMs(
                    channel.p99_latency_ms ?? channel.metrics.avg_latency_ms
                  )}
              </div>
            </div>
          </div>

          {channel.timeline && channel.timeline.length > 0 && (
            <div className='token-card space-y-2.5 p-4'>
              <div className='flex items-center justify-between text-[12px]'>
                <span className='font-semibold text-[var(--text-primary)]'>
                  窗口红绿健康时间条
                </span>
                <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                  {timelineRange ?? '悬停分片查看单桶完成率'}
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
            <TabsList variant='underline'>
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
                    <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-6 text-center text-[13px] text-[var(--text-muted)]'>
                      暂无该渠道的状态变迁或探测事件。
                    </p>
                  ) : (
                    <div className='space-y-3'>
                      {items.map((ev) => (
                        <div
                          key={ev.id}
                          className='token-card space-y-2 p-3.5 text-[12px]'
                        >
                          <div className='flex flex-wrap items-center justify-between gap-2'>
                            <div className='flex items-center gap-2'>
                              <StatusBadge
                                domain='channelHealthEvent'
                                value={ev.event_type}
                                dot
                              />
                              <span className='font-semibold text-[var(--text-primary)]'>
                                {healthEventTypeLabel(ev.event_type)}
                              </span>
                            </div>
                            <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                              {formatDateTime(ev.created_at, true)}
                            </span>
                          </div>
                          <div className='font-mono-tabular text-[11.5px] text-[var(--text-secondary)]'>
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
                            <JsonView value={ev.detail} title='事件详情' />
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
                <p className='rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-surface-subtle)] p-6 text-center text-[13px] text-[var(--text-muted)]'>
                  当前渠道下暂无密钥明细。
                </p>
              ) : (
                <div className='space-y-2.5'>
                  {channel.key_details.map((k) => {
                    const keyState = !k.enabled
                      ? 'DISABLED'
                      : k.cooldown_remaining_ms > 0
                        ? 'COOLDOWN'
                        : 'HEALTHY'
                    return (
                      <div
                        key={k.id}
                        className={cn(
                          'token-card flex flex-wrap items-center justify-between gap-2 p-3.5 text-[12px]',
                          keyState === 'COOLDOWN' &&
                            'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)]/45'
                        )}
                      >
                        <div className='space-y-1'>
                          <div className='flex items-center gap-2'>
                            <span className='font-semibold text-[var(--text-primary)]'>
                              {k.label}
                            </span>
                            <span className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                              {k.secret_hint}
                            </span>
                            <Badge
                              variant='outline'
                              className='font-mono-tabular px-1.5 py-0 text-[10.5px]'
                            >
                              W{k.weight}
                            </Badge>
                          </div>
                          {k.last_error_code && (
                            <div className='font-mono-tabular text-[11.5px] text-[var(--status-danger)]'>
                              最近错误：{k.last_error_code}（连续失败{' '}
                              {k.consecutive_failures} 次）
                            </div>
                          )}
                        </div>
                        <div className='flex items-center gap-2'>
                          {k.cooldown_remaining_ms > 0 && (
                            <span className='font-mono-tabular text-[11.5px] font-medium text-[var(--status-warning)]'>
                              剩余 {formatDurationMs(k.cooldown_remaining_ms)}
                            </span>
                          )}
                          <StatusBadge
                            domain='keyHealth'
                            value={keyState}
                            dot
                          />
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
