import { type UseQueryResult } from '@tanstack/react-query'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { FilterToolbar } from '@gateway/console-ui/page/filter-toolbar'
import { QueryContent } from '@gateway/console-ui/page/query-content'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@gateway/console-ui/ui/select'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Activity, RotateCcw, SlidersHorizontal } from 'lucide-react'
import {
  type ChannelHealthEvent,
  type ChannelHealthEventType,
  type ChannelHealthSummaryItem,
} from '@/api/channel-health'
import { type KeysetCursor } from '@/api/shared'
import { ProviderBadge } from '@/components/display/provider-badge'
import { StatusBadge } from '@/components/display/status-badge'
import {
  describeChannelRuntimeState,
  formatBalanceSummary,
  formatLatencyMs,
  formatPercent,
  healthEventTypeLabel,
  resolveEffectiveChannelStatus,
} from './channel-health-format'

const EVENT_TYPES: readonly ChannelHealthEventType[] = [
  'PROBE_OK',
  'PROBE_FAIL',
  'CIRCUIT_OPEN',
  'CIRCUIT_RESET',
  'SOFT_BUDGET_DISABLED',
  'RUNTIME_OVERRIDE',
]

function rateTextClass(rate: number | null): string {
  if (rate === null) return 'text-[var(--text-muted)]'
  if (rate >= 0.95) return 'text-[var(--status-success)]'
  if (rate >= 0.7) return 'text-[var(--status-warning)]'
  return 'text-[var(--status-danger)]'
}

type ChannelHealthMatrixTableProps = {
  channels: ChannelHealthSummaryItem[]
  selectedChannelId?: string | null
  probePending: boolean
  resetPending: boolean
  onSelectChannel: (channelId: string) => void
  onProbe: (channel: ChannelHealthSummaryItem) => void
  onReset: (channel: ChannelHealthSummaryItem) => void
  onOpenOverride: (channel: ChannelHealthSummaryItem) => void
}

export function ChannelHealthMatrixTable({
  channels,
  selectedChannelId,
  probePending,
  resetPending,
  onSelectChannel,
  onProbe,
  onReset,
  onOpenOverride,
}: ChannelHealthMatrixTableProps) {
  return (
    <DataTableCard
      isEmpty={channels.length === 0}
      emptyTitle='暂无匹配的渠道'
      emptyDescription='调整上方筛选条件以查看渠道实时健康矩阵。'
      countLabel={`共 ${channels.length} 个渠道`}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>渠道</TableHead>
            <TableHead>实时状态</TableHead>
            <TableHead className='text-right'>完成率 / 429</TableHead>
            <TableHead>密钥池</TableHead>
            <TableHead className='text-right'>P50/P95 首字 &amp; P99</TableHead>
            <TableHead>运行时覆盖</TableHead>
            <TableHead className='w-px text-right'>操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {channels.map((item) => {
            const runtimeSub = describeChannelRuntimeState(item)
            const attempts = item.attempts_total ?? item.metrics.request_count
            const fails =
              item.channel_failures_total ?? item.metrics.error_count
            const rate =
              item.complete_rate !== undefined
                ? item.complete_rate
                : attempts > 0
                  ? (attempts - fails) / attempts
                  : null
            const balance = formatBalanceSummary(item.upstream_balance_snapshot)
            const isSelected = selectedChannelId === item.channel_id
            return (
              <TableRow
                key={item.channel_id}
                data-state={isSelected ? 'selected' : undefined}
              >
                <TableCell>
                  <div className='flex items-center gap-2'>
                    <ProviderBadge provider={item.provider_preset} />
                    <button
                      type='button'
                      className={cn(
                        'text-left font-semibold transition-colors hover:text-[var(--brand-text)] hover:underline',
                        isSelected
                          ? 'text-[var(--brand-on-soft)]'
                          : 'text-[var(--text-primary)]'
                      )}
                      onClick={() => onSelectChannel(item.channel_id)}
                    >
                      {item.channel_name}
                    </button>
                  </div>
                  <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                    {item.provider_preset} · P{item.priority} / W{item.weight}
                    {balance ? ` · ${balance}` : ''}
                  </div>
                </TableCell>
                <TableCell>
                  <div className='space-y-1'>
                    <StatusBadge
                      domain='channelHealthStatus'
                      value={resolveEffectiveChannelStatus(item)}
                      dot
                    />
                    {runtimeSub && (
                      <div
                        className='max-w-44 truncate text-[11.5px] text-[var(--text-muted)]'
                        title={runtimeSub}
                      >
                        {runtimeSub}
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell className='font-mono-tabular text-right text-[12px]'>
                  <div
                    className={cn(
                      'text-[13px] font-semibold',
                      rateTextClass(rate)
                    )}
                  >
                    {formatPercent(rate)}
                  </div>
                  <div className='text-[var(--text-muted)]'>
                    {attempts}次 · 429: {item.rate_limited_429 ?? 0}
                  </div>
                </TableCell>
                <TableCell className='font-mono-tabular text-[12px]'>
                  <div className='font-medium text-[var(--text-primary)]'>
                    {item.keys.healthy} / {item.keys.enabled} 活跃
                  </div>
                  {item.keys.cooled > 0 && (
                    <Badge
                      variant='warning'
                      className='mt-1 px-1.5 py-0 text-[10.5px]'
                    >
                      冷却 {item.keys.cooled}
                    </Badge>
                  )}
                </TableCell>
                <TableCell className='font-mono-tabular text-right text-[12px]'>
                  <div className='text-[var(--text-primary)]'>
                    {formatLatencyMs(
                      item.p50_ttft_ms ?? item.metrics.avg_ttft_ms
                    )}{' '}
                    / {formatLatencyMs(item.p95_ttft_ms)}
                  </div>
                  <div className='text-[var(--text-muted)]'>
                    P99{' '}
                    {formatLatencyMs(
                      item.p99_latency_ms ?? item.metrics.avg_latency_ms
                    )}
                    {item.cache_hit_rate != null
                      ? ` · KV ${formatPercent(item.cache_hit_rate)}`
                      : ''}
                  </div>
                </TableCell>
                <TableCell>
                  {item.runtime_override ? (
                    <div className='space-y-1'>
                      <StatusBadge
                        domain='channelForcedStatus'
                        value={item.runtime_override.forced_status}
                        dot
                      />
                      {item.runtime_override.reason && (
                        <div
                          className='max-w-36 truncate text-[11.5px] text-[var(--text-muted)]'
                          title={item.runtime_override.reason}
                        >
                          {item.runtime_override.reason}
                        </div>
                      )}
                    </div>
                  ) : (
                    <span className='text-[12px] text-[var(--text-muted)]'>
                      无覆盖
                    </span>
                  )}
                </TableCell>
                <TableCell className='w-px text-right whitespace-nowrap'>
                  <div className='inline-flex items-center gap-1'>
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
                      variant={item.runtime_override ? 'soft' : 'outline'}
                      onClick={() => onOpenOverride(item)}
                    >
                      <SlidersHorizontal className='size-3.5' />
                      运行时覆盖
                    </Button>
                    <Button
                      type='button'
                      size='sm'
                      variant='ghost'
                      className='text-[var(--brand-text)]'
                      onClick={() => onSelectChannel(item.channel_id)}
                    >
                      {isSelected ? '查看中' : '详情'}
                    </Button>
                  </div>
                </TableCell>
              </TableRow>
            )
          })}
        </TableBody>
      </Table>
    </DataTableCard>
  )
}

type ChannelHealthEventsSectionProps = {
  eventsQuery: UseQueryResult<{
    items: ChannelHealthEvent[]
    next_cursor: KeysetCursor | null
  }>
  eventTypeFilter: 'ALL' | ChannelHealthEventType
  channelFilter: string
  channels: ChannelHealthSummaryItem[]
  canGoPrev: boolean
  channelNameById: Map<string, string>
  onEventTypeFilterChange: (next: 'ALL' | ChannelHealthEventType) => void
  onChannelFilterChange: (next: string) => void
  onPrevPage: () => void
  onNextPage: (cursor: KeysetCursor) => void
  onSelectChannel: (channelId: string) => void
}

export function ChannelHealthEventsSection({
  eventsQuery,
  eventTypeFilter,
  channelFilter,
  channels,
  canGoPrev,
  channelNameById,
  onEventTypeFilterChange,
  onChannelFilterChange,
  onPrevPage,
  onNextPage,
  onSelectChannel,
}: ChannelHealthEventsSectionProps) {
  return (
    <div className='space-y-4'>
      <FilterToolbar
        rightSlot={
          <span className='text-[12px] text-[var(--text-muted)]'>
            记录主动测活、熔断触发/解除、软预算停用与运行时覆盖变更
          </span>
        }
      >
        <Select
          value={eventTypeFilter}
          onValueChange={(value) =>
            onEventTypeFilterChange(value as 'ALL' | ChannelHealthEventType)
          }
        >
          <SelectTrigger
            aria-label='筛选事件类型'
            className='h-8 w-44 bg-[var(--bg-surface)] text-[12px]'
          >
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

        <Select value={channelFilter} onValueChange={onChannelFilterChange}>
          <SelectTrigger
            aria-label='按渠道筛选事件'
            className='h-8 w-44 bg-[var(--bg-surface)] text-[12px]'
          >
            <SelectValue placeholder='全部渠道' />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value='ALL'>全部渠道</SelectItem>
            {channels.map((ch) => (
              <SelectItem key={ch.channel_id} value={ch.channel_id}>
                {ch.channel_name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FilterToolbar>

      <QueryContent query={eventsQuery}>
        {({ items, next_cursor }) => (
          <DataTableCard
            isEmpty={items.length === 0}
            emptyTitle='暂无匹配的健康与探测事件'
            emptyDescription='当渠道触发熔断、主动测活或运行时覆盖变更时，将在此记录完整轨迹。'
            countLabel={`本页 ${items.length} 条事件`}
            hasPrev={canGoPrev}
            hasNext={Boolean(next_cursor)}
            onPrev={onPrevPage}
            onNext={() => {
              if (next_cursor) onNextPage(next_cursor)
            }}
          >
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>时间</TableHead>
                  <TableHead>渠道 / 密钥</TableHead>
                  <TableHead>事件类型</TableHead>
                  <TableHead className='text-right'>HTTP / 延迟</TableHead>
                  <TableHead>错误码 / 详情</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {items.map((ev) => (
                  <TableRow key={ev.id}>
                    <TableCell className='font-mono-tabular text-[12px] whitespace-nowrap text-[var(--text-muted)]'>
                      {formatDateTime(ev.created_at, true)}
                    </TableCell>
                    <TableCell>
                      <button
                        type='button'
                        className='text-left text-[13px] font-semibold text-[var(--text-primary)] transition-colors hover:text-[var(--brand-text)] hover:underline'
                        onClick={() => onSelectChannel(ev.channel_id)}
                      >
                        {ev.channel_name ??
                          channelNameById.get(ev.channel_id) ??
                          ev.channel_id}
                      </button>
                      {ev.channel_key_label && (
                        <div className='font-mono-tabular mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                          Key: {ev.channel_key_label}
                        </div>
                      )}
                    </TableCell>
                    <TableCell className='whitespace-nowrap'>
                      <StatusBadge
                        domain='channelHealthEvent'
                        value={ev.event_type}
                        dot
                      />
                    </TableCell>
                    <TableCell className='font-mono-tabular text-right text-[12px] whitespace-nowrap'>
                      {ev.http_status ?? '—'} /{' '}
                      {ev.latency_ms !== null
                        ? formatLatencyMs(ev.latency_ms)
                        : '—'}
                    </TableCell>
                    <TableCell className='font-mono-tabular max-w-md truncate text-[12px] text-[var(--text-muted)]'>
                      {ev.error_code ? `${ev.error_code} · ` : ''}
                      {JSON.stringify(ev.detail)}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </DataTableCard>
        )}
      </QueryContent>
    </div>
  )
}
