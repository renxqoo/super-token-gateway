import { useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { channelHealthApi } from '@/api'
import { RotateCcw, SlidersHorizontal } from 'lucide-react'
import {
  CartesianGrid,
  Legend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts'
import { toast } from 'sonner'
import {
  type ChannelHealthEventType,
  type ChannelHealthSummaryItem,
  type ChannelHealthWindow,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { describeError } from '@/lib/api-error'
import { formatDateTime } from '@/lib/datetime'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table'
import { StatusBadge } from '@/components/display/status-badge'
import { PageLayout } from '@/components/page/page-layout'
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import { RuntimeOverrideDialog } from './runtime-override-dialog'

const WINDOWS: readonly ChannelHealthWindow[] = ['15m', '1h', '6h', '24h', '7d']

const EVENT_TYPES: readonly ChannelHealthEventType[] = [
  'PROBE_OK',
  'PROBE_FAIL',
  'CIRCUIT_OPEN',
  'CIRCUIT_RESET',
  'SOFT_BUDGET_DISABLED',
  'RUNTIME_OVERRIDE',
]

export function ChannelHealthPage() {
  const queryClient = useQueryClient()
  const [windowVal, setWindowVal] = useState<ChannelHealthWindow>('24h')
  const [channelFilter, setChannelFilter] = useState<string>('all')
  const [bucket, setBucket] = useState<'hour' | 'day'>('hour')
  const [eventTypeFilter, setEventTypeFilter] = useState<
    'all' | ChannelHealthEventType
  >('all')
  const [eventCursorStack, setEventCursorStack] = useState<
    (KeysetCursor | null)[]
  >([null])
  const [overrideTarget, setOverrideTarget] =
    useState<ChannelHealthSummaryItem | null>(null)
  const [resettingId, setResettingId] = useState<string | null>(null)

  const currentEventCursor =
    eventCursorStack[eventCursorStack.length - 1] ?? null

  const summaryQuery = useQuery({
    queryKey: ['admin-channel-health-summary', windowVal],
    queryFn: () => channelHealthApi.getSummary({ window: windowVal }),
  })

  const timeseriesQuery = useQuery({
    queryKey: ['admin-channel-health-timeseries', channelFilter, bucket],
    queryFn: () =>
      channelHealthApi.getTimeseries({
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        bucket,
      }),
    retry: false,
  })

  const eventsQuery = useQuery({
    queryKey: [
      'admin-channel-health-events',
      channelFilter,
      eventTypeFilter,
      currentEventCursor,
    ],
    queryFn: () =>
      channelHealthApi.listEvents({
        ...(channelFilter !== 'all' ? { channel_id: channelFilter } : {}),
        ...(eventTypeFilter !== 'all' ? { event_type: eventTypeFilter } : {}),
        limit: 30,
        ...(currentEventCursor
          ? {
              before_created_at: currentEventCursor.before_created_at,
              before_id: currentEventCursor.before_id,
            }
          : {}),
      }),
    retry: false,
  })

  const resetCircuitMutation = useMutation({
    mutationFn: (channelId: string) => channelHealthApi.resetCircuit(channelId),
    onMutate: (channelId) => setResettingId(channelId),
    onSuccess: ({ data }) => {
      toast.success(
        `熔断已解除，重置 ${data.reset_keys} 个密钥冷却状态（配置纪元 #${data.config_epoch}）`
      )
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-summary'],
      })
      void queryClient.invalidateQueries({
        queryKey: ['admin-channel-health-events'],
      })
      void queryClient.invalidateQueries({ queryKey: ['admin-action-items'] })
    },
    onError: (err) => toast.error(describeError(err).message),
    onSettled: () => setResettingId(null),
  })

  const summaryItems = useMemo(
    () => summaryQuery.data?.items ?? [],
    [summaryQuery.data?.items]
  )

  const chartPoints = useMemo(() => {
    return (timeseriesQuery.data?.items ?? []).map((point) => ({
      bucket:
        bucket === 'day'
          ? point.bucket.slice(0, 10)
          : point.bucket.slice(5, 16).replace('T', ' '),
      avgLatency: point.avg_latency_ms ?? 0,
      avgTtft: point.avg_ttft_ms ?? 0,
      errorPct: Number((point.error_rate * 100).toFixed(2)),
      requests: point.request_count,
    }))
  }, [timeseriesQuery.data?.items, bucket])

  return (
    <PageLayout
      title='渠道健康看板'
      description='实时观测上游渠道可用率、密钥冷却状态、延迟与 TTFT 趋势及故障事件流，支持一键解除熔断与临时摘流覆盖。'
      actions={
        <div
          className='flex flex-wrap items-center gap-1'
          role='group'
          aria-label='健康统计窗口'
        >
          {WINDOWS.map((win) => (
            <Button
              key={win}
              type='button'
              size='sm'
              variant={windowVal === win ? 'default' : 'outline'}
              onClick={() => setWindowVal(win)}
            >
              {win}
            </Button>
          ))}
        </div>
      }
    >
      <SectionCard
        title={`渠道实时健康状态板（窗口：${windowVal}）`}
        description='展示各渠道密钥池健康比例、窗口内请求错误率、平均延迟/TTFT 及运行时覆盖状态。'
      >
        <QueryContent query={summaryQuery}>
          {({ items }) =>
            items.length === 0 ? (
              <div className='rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground'>
                暂无渠道配置。
              </div>
            ) : (
              <div className='overflow-x-auto rounded-md border'>
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>渠道</TableHead>
                      <TableHead>健康状态</TableHead>
                      <TableHead>密钥池（健康/启用/总）</TableHead>
                      <TableHead className='text-right'>
                        请求 / 错误率
                      </TableHead>
                      <TableHead className='text-right'>
                        平均延迟 / TTFT
                      </TableHead>
                      <TableHead>运行时覆盖</TableHead>
                      <TableHead className='text-right'>处置</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {items.map((item) => (
                      <TableRow key={item.channel_id}>
                        <TableCell>
                          <div className='font-medium'>{item.channel_name}</div>
                          <div className='text-xs text-muted-foreground'>
                            {item.provider_preset} · P{item.priority}/W
                            {item.weight}
                          </div>
                          {item.auto_disabled_reason && (
                            <Badge
                              variant='destructive'
                              className='mt-1 text-[11px]'
                            >
                              {item.auto_disabled_reason}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell>
                          <StatusBadge
                            domain='channelHealthStatus'
                            value={item.status}
                          />
                        </TableCell>
                        <TableCell className='font-mono text-xs tabular-nums'>
                          <div>
                            {item.keys.healthy} / {item.keys.enabled} /{' '}
                            {item.keys.total}
                          </div>
                          {item.keys.cooled > 0 && (
                            <Badge
                              variant='outline'
                              className='mt-1 border-amber-600/30 bg-amber-500/10 text-[11px] text-amber-800 dark:text-amber-300'
                            >
                              冷却中 {item.keys.cooled}
                            </Badge>
                          )}
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs tabular-nums'>
                          <div>
                            {item.metrics.request_count.toLocaleString()} 次
                          </div>
                          <div
                            className={
                              item.metrics.error_rate > 0.05
                                ? 'text-destructive'
                                : 'text-muted-foreground'
                            }
                          >
                            错误率 {(item.metrics.error_rate * 100).toFixed(2)}%
                          </div>
                        </TableCell>
                        <TableCell className='text-right font-mono text-xs tabular-nums'>
                          <div>
                            {item.metrics.avg_latency_ms !== null
                              ? `${item.metrics.avg_latency_ms} ms`
                              : '—'}
                          </div>
                          <div className='text-muted-foreground'>
                            TTFT{' '}
                            {item.metrics.avg_ttft_ms !== null
                              ? `${item.metrics.avg_ttft_ms} ms`
                              : '—'}
                          </div>
                        </TableCell>
                        <TableCell>
                          {item.runtime_override ? (
                            <div className='space-y-1'>
                              <StatusBadge
                                domain='channelForcedStatus'
                                value={item.runtime_override.forced_status}
                              />
                              {item.runtime_override.reason && (
                                <div className='max-w-44 truncate text-xs text-muted-foreground'>
                                  {item.runtime_override.reason}
                                </div>
                              )}
                              {item.runtime_override.expires_at && (
                                <div className='text-[11px] text-muted-foreground'>
                                  至{' '}
                                  {formatDateTime(
                                    item.runtime_override.expires_at
                                  )}
                                </div>
                              )}
                            </div>
                          ) : (
                            <span className='text-xs text-muted-foreground'>
                              无覆盖
                            </span>
                          )}
                        </TableCell>
                        <TableCell className='text-right'>
                          <div className='inline-flex flex-wrap justify-end gap-1'>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              disabled={resettingId === item.channel_id}
                              onClick={() =>
                                resetCircuitMutation.mutate(item.channel_id)
                              }
                            >
                              <RotateCcw className='size-3.5' />
                              {resettingId === item.channel_id
                                ? '重置中…'
                                : '解除熔断'}
                            </Button>
                            <Button
                              type='button'
                              size='sm'
                              variant='outline'
                              onClick={() => setOverrideTarget(item)}
                            >
                              <SlidersHorizontal className='size-3.5' />
                              运行时覆盖
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              </div>
            )
          }
        </QueryContent>
      </SectionCard>

      <SectionCard
        title='延迟与错误率趋势'
        description='按小时或按天聚合渠道平均延迟、TTFT 与错误率。'
        actions={
          <div className='flex flex-wrap items-center gap-2'>
            <Select
              value={channelFilter}
              onValueChange={(value) => {
                setChannelFilter(value)
                setEventCursorStack([null])
              }}
            >
              <SelectTrigger className='w-48'>
                <SelectValue placeholder='全部渠道' />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='all'>全部渠道</SelectItem>
                {summaryItems.map((ch) => (
                  <SelectItem key={ch.channel_id} value={ch.channel_id}>
                    {ch.channel_name}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <Select
              value={bucket}
              onValueChange={(value) => setBucket(value as 'hour' | 'day')}
            >
              <SelectTrigger className='w-28'>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value='hour'>按小时</SelectItem>
                <SelectItem value='day'>按天</SelectItem>
              </SelectContent>
            </Select>
          </div>
        }
      >
        {chartPoints.length === 0 ? (
          <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
            所选范围内暂无健康时序采样。
          </div>
        ) : (
          <div className='h-64 w-full'>
            <ResponsiveContainer width='100%' height='100%'>
              <LineChart
                data={chartPoints}
                margin={{ top: 8, right: 16, left: 0, bottom: 0 }}
              >
                <CartesianGrid strokeDasharray='3 3' className='stroke-muted' />
                <XAxis dataKey='bucket' tick={{ fontSize: 11 }} />
                <YAxis yAxisId='ms' tick={{ fontSize: 11 }} unit='ms' />
                <YAxis
                  yAxisId='pct'
                  orientation='right'
                  tick={{ fontSize: 11 }}
                  unit='%'
                />
                <Tooltip />
                <Legend />
                <Line
                  yAxisId='ms'
                  type='monotone'
                  dataKey='avgLatency'
                  name='平均延迟 (ms)'
                  stroke='var(--color-chart-1, #2563eb)'
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  yAxisId='ms'
                  type='monotone'
                  dataKey='avgTtft'
                  name='平均 TTFT (ms)'
                  stroke='var(--color-chart-3, #10b981)'
                  strokeWidth={2}
                  dot={false}
                />
                <Line
                  yAxisId='pct'
                  type='monotone'
                  dataKey='errorPct'
                  name='错误率 (%)'
                  stroke='var(--color-chart-5, #ef4444)'
                  strokeWidth={2}
                  dot={false}
                />
              </LineChart>
            </ResponsiveContainer>
          </div>
        )}
      </SectionCard>

      <SectionCard
        title='健康事件流'
        description='记录主动测活、熔断触发/解除、软预算停用与运行时覆盖变更。'
        actions={
          <Select
            value={eventTypeFilter}
            onValueChange={(value) => {
              setEventTypeFilter(value as 'all' | ChannelHealthEventType)
              setEventCursorStack([null])
            }}
          >
            <SelectTrigger className='w-44'>
              <SelectValue placeholder='全部事件类型' />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value='all'>全部事件类型</SelectItem>
              {EVENT_TYPES.map((type) => (
                <SelectItem key={type} value={type}>
                  {type}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      >
        <QueryContent query={eventsQuery}>
          {({ items, next_cursor }) => (
            <div className='space-y-3'>
              {items.length === 0 ? (
                <div className='rounded-md border border-dashed p-6 text-center text-sm text-muted-foreground'>
                  暂无匹配的健康事件。
                </div>
              ) : (
                <div className='overflow-x-auto rounded-md border'>
                  <Table>
                    <TableHeader>
                      <TableRow>
                        <TableHead>时间</TableHead>
                        <TableHead>渠道 / 密钥</TableHead>
                        <TableHead>事件类型</TableHead>
                        <TableHead>HTTP / 延迟</TableHead>
                        <TableHead>错误码 / 详情</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {items.map((ev) => (
                        <TableRow key={ev.id}>
                          <TableCell className='text-xs whitespace-nowrap text-muted-foreground'>
                            {formatDateTime(ev.created_at)}
                          </TableCell>
                          <TableCell>
                            <div className='text-sm font-medium'>
                              {ev.channel_name ?? ev.channel_id}
                            </div>
                            {ev.channel_key_label && (
                              <div className='text-xs text-muted-foreground'>
                                Key: {ev.channel_key_label}
                              </div>
                            )}
                          </TableCell>
                          <TableCell>
                            <StatusBadge
                              domain='channelHealthEvent'
                              value={ev.event_type}
                            />
                          </TableCell>
                          <TableCell className='font-mono text-xs tabular-nums'>
                            {ev.http_status ?? '—'} /{' '}
                            {ev.latency_ms !== null ? `${ev.latency_ms}ms` : '—'}
                          </TableCell>
                          <TableCell className='max-w-md truncate font-mono text-xs text-muted-foreground'>
                            {ev.error_code ? `${ev.error_code} · ` : ''}
                            {JSON.stringify(ev.detail)}
                          </TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
              <div className='flex items-center justify-between'>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={eventCursorStack.length <= 1}
                  onClick={() =>
                    setEventCursorStack((prev) =>
                      prev.length > 1 ? prev.slice(0, -1) : prev
                    )
                  }
                >
                  上一页
                </Button>
                <Button
                  type='button'
                  size='sm'
                  variant='outline'
                  disabled={!next_cursor}
                  onClick={() => {
                    if (next_cursor) {
                      setEventCursorStack((prev) => [...prev, next_cursor])
                    }
                  }}
                >
                  下一页
                </Button>
              </div>
            </div>
          )}
        </QueryContent>
      </SectionCard>

      {overrideTarget && (
        <RuntimeOverrideDialog
          key={overrideTarget.channel_id}
          item={overrideTarget}
          onClose={() => setOverrideTarget(null)}
        />
      )}
    </PageLayout>
  )
}
