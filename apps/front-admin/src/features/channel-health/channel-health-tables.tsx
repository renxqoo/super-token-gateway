import { type UseQueryResult } from '@tanstack/react-query'
import { Activity, RotateCcw, SlidersHorizontal } from 'lucide-react'
import {
  type ChannelHealthEvent,
  type ChannelHealthEventType,
  type ChannelHealthSummaryItem,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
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
import { QueryContent } from '@/components/page/query-content'
import { SectionCard } from '@/components/page/section-card'
import {
  describeChannelRuntimeState,
  formatBalanceSummary,
  formatLatencyMs,
  formatPercent,
  healthEventTypeLabel,
} from './channel-health-format'

const EVENT_TYPES: readonly ChannelHealthEventType[] = [
  'PROBE_OK',
  'PROBE_FAIL',
  'CIRCUIT_OPEN',
  'CIRCUIT_RESET',
  'SOFT_BUDGET_DISABLED',
  'RUNTIME_OVERRIDE',
]

type ChannelHealthMatrixTableProps = {
  channels: ChannelHealthSummaryItem[]
  probePending: boolean
  resetPending: boolean
  onSelectChannel: (channelId: string) => void
  onProbe: (channel: ChannelHealthSummaryItem) => void
  onReset: (channel: ChannelHealthSummaryItem) => void
  onOpenOverride: (channel: ChannelHealthSummaryItem) => void
}

export function ChannelHealthMatrixTable({
  channels,
  probePending,
  resetPending,
  onSelectChannel,
  onProbe,
  onReset,
  onOpenOverride,
}: ChannelHealthMatrixTableProps) {
  return (
    <SectionCard
      title='渠道实时健康矩阵'
      description='点击渠道名称查看分钟/小时级趋势图、异常分类明细、事件时间线及密钥池状态。'
    >
      {channels.length === 0 ? (
        <div className='rounded-md border border-dashed p-8 text-center text-sm text-muted-foreground'>
          当前筛选条件下暂无匹配的渠道。
        </div>
      ) : (
        <div className='overflow-x-auto rounded-md border'>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>渠道</TableHead>
                <TableHead>实时状态</TableHead>
                <TableHead>完成率 / 429</TableHead>
                <TableHead>密钥池</TableHead>
                <TableHead>P50 / P95 首字 & P99</TableHead>
                <TableHead>缓存 / 余额</TableHead>
                <TableHead>运行时覆盖</TableHead>
                <TableHead className='text-right'>处置</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {channels.map((item) => {
                const runtimeSub = describeChannelRuntimeState(item)
                const attempts =
                  item.attempts_total ?? item.metrics.request_count
                const fails =
                  item.channel_failures_total ?? item.metrics.error_count
                const rate =
                  item.complete_rate !== undefined
                    ? item.complete_rate
                    : attempts > 0
                      ? (attempts - fails) / attempts
                      : null
                const balance = formatBalanceSummary(
                  item.upstream_balance_snapshot
                )
                return (
                  <TableRow key={item.channel_id}>
                    <TableCell>
                      <Button
                        variant='link'
                        className='h-auto p-0 font-medium'
                        onClick={() => onSelectChannel(item.channel_id)}
                      >
                        {item.channel_name}
                      </Button>
                      <div className='text-xs text-muted-foreground'>
                        {item.provider_preset} · P{item.priority}/W{item.weight}
                      </div>
                    </TableCell>
                    <TableCell>
                      <div className='space-y-1'>
                        <StatusBadge
                          domain='channelHealthStatus'
                          value={item.status}
                        />
                        {runtimeSub && (
                          <div className='max-w-44 truncate text-xs text-muted-foreground'>
                            {runtimeSub}
                          </div>
                        )}
                      </div>
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      <div className='text-sm font-medium text-foreground'>
                        {formatPercent(rate)}
                      </div>
                      <div className='text-muted-foreground'>
                        {attempts}次 · {fails}败 · 429:
                        {item.rate_limited_429 ?? 0}
                      </div>
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      <div>
                        {item.keys.healthy}/{item.keys.enabled}/
                        {item.keys.total}
                      </div>
                      {item.keys.cooled > 0 && (
                        <Badge
                          variant='outline'
                          className='mt-1 border-amber-600/30 bg-amber-500/10 text-[10px] text-amber-800 dark:text-amber-300'
                        >
                          冷却 {item.keys.cooled}
                        </Badge>
                      )}
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      <div>
                        {formatLatencyMs(
                          item.p50_ttft_ms ?? item.metrics.avg_ttft_ms
                        )}{' '}
                        / {formatLatencyMs(item.p95_ttft_ms)}
                      </div>
                      <div className='text-muted-foreground'>
                        P99{' '}
                        {formatLatencyMs(
                          item.p99_latency_ms ?? item.metrics.avg_latency_ms
                        )}
                      </div>
                    </TableCell>
                    <TableCell className='font-mono text-xs tabular-nums'>
                      <div>缓存 {formatPercent(item.cache_hit_rate)}</div>
                      <div className='text-muted-foreground'>
                        {balance ?? '—'}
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
                            <div className='max-w-36 truncate text-xs text-muted-foreground'>
                              {item.runtime_override.reason}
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
                          disabled={probePending}
                          onClick={() => onProbe(item)}
                        >
                          <Activity className='size-3.5' />
                          测活
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          disabled={resetPending}
                          onClick={() => onReset(item)}
                        >
                          <RotateCcw className='size-3.5' />
                          解除熔断
                        </Button>
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          onClick={() => onOpenOverride(item)}
                        >
                          <SlidersHorizontal className='size-3.5' />
                          运行时覆盖
                        </Button>
                      </div>
                    </TableCell>
                  </TableRow>
                )
              })}
            </TableBody>
          </Table>
        </div>
      )}
    </SectionCard>
  )
}

type ChannelHealthEventsSectionProps = {
  eventsQuery: UseQueryResult<{
    items: ChannelHealthEvent[]
    next_cursor: KeysetCursor | null
  }>
  eventTypeFilter: 'ALL' | ChannelHealthEventType
  canGoPrev: boolean
  channelNameById: Map<string, string>
  onEventTypeFilterChange: (next: 'ALL' | ChannelHealthEventType) => void
  onPrevPage: () => void
  onNextPage: (cursor: KeysetCursor) => void
  onSelectChannel: (channelId: string) => void
}

export function ChannelHealthEventsSection({
  eventsQuery,
  eventTypeFilter,
  canGoPrev,
  channelNameById,
  onEventTypeFilterChange,
  onPrevPage,
  onNextPage,
  onSelectChannel,
}: ChannelHealthEventsSectionProps) {
  return (
    <SectionCard
      title='近期健康与探测事件'
      description='记录主动测活、熔断触发/解除、软预算停用与运行时覆盖变更。'
      actions={
        <Select
          value={eventTypeFilter}
          onValueChange={(value) =>
            onEventTypeFilterChange(value as 'ALL' | ChannelHealthEventType)
          }
        >
          <SelectTrigger className='w-44'>
            <SelectValue placeholder='全部事件类型' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部事件类型</SelectItem>
            {EVENT_TYPES.map((type) => (
              <SelectItem key={type} value={type}>
                {healthEventTypeLabel(type)}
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
                        <TableCell className='font-mono text-xs whitespace-nowrap text-muted-foreground'>
                          {formatDateTime(ev.created_at, true)}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant='link'
                            className='h-auto p-0 text-xs font-medium'
                            onClick={() => onSelectChannel(ev.channel_id)}
                          >
                            {ev.channel_name ??
                              channelNameById.get(ev.channel_id) ??
                              ev.channel_id}
                          </Button>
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
                          {ev.latency_ms !== null
                            ? formatLatencyMs(ev.latency_ms)
                            : '—'}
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
                disabled={!canGoPrev}
                onClick={onPrevPage}
              >
                上一页
              </Button>
              <Button
                type='button'
                size='sm'
                variant='outline'
                disabled={!next_cursor}
                onClick={() => {
                  if (next_cursor) onNextPage(next_cursor)
                }}
              >
                下一页
              </Button>
            </div>
          </div>
        )}
      </QueryContent>
    </SectionCard>
  )
}
