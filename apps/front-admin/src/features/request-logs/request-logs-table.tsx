import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { DataTableCard } from '@gateway/console-ui/page/data-table-card'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { ArrowRight, Eye } from 'lucide-react'
import { type AdminRequestLog } from '@/api/observability'
import { ProviderBadge } from '@/components/display/provider-badge'

function httpStatusChipClass(status: number): string {
  if (status >= 500) {
    return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
  if (status === 429 || status >= 400) {
    return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  }
  return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
}

function attemptSummaryMeta(log: AdminRequestLog): {
  label: string
  className: string
} {
  const count = log.attempts.length
  if (count <= 1) {
    return {
      label: `${count} 次`,
      className: 'text-[var(--text-muted)]',
    }
  }
  if (log.http_status >= 400) {
    return {
      label: `${count} 次失败`,
      className:
        'rounded-md border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-2 py-0.5 font-semibold text-[var(--status-danger)]',
    }
  }
  return {
    label: `${count} 次切流`,
    className:
      'rounded-md border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-2 py-0.5 font-semibold text-[var(--status-warning)]',
  }
}

export function RequestLogsTable({
  items,
  inspectingId,
  hasActiveFilters,
  hasPrev,
  hasNext,
  onPrev,
  onNext,
  onInspect,
  onResetFilters,
  onSwitchToCharges,
}: {
  items: readonly AdminRequestLog[]
  inspectingId: string | null
  hasActiveFilters: boolean
  hasPrev: boolean
  hasNext: boolean
  onPrev: () => void
  onNext: () => void
  onInspect: (requestId: string) => void
  onResetFilters: () => void
  onSwitchToCharges?: () => void
}) {
  return (
    <DataTableCard
      isEmpty={items.length === 0}
      emptyTitle='暂无匹配的请求日志。'
      emptyDescription='网关默认仅记录异常/失败请求的排障诊断日志（4xx/5xx），全部成功调用与计费明细请查看「全局账单明细」，或放宽当前筛选条件。'
      emptyAction={
        <div className='flex flex-wrap items-center justify-center gap-2'>
          {onSwitchToCharges && (
            <Button
              type='button'
              size='sm'
              variant='soft'
              onClick={onSwitchToCharges}
            >
              <span>前往全局账单明细</span>
              <ArrowRight className='size-3.5' aria-hidden='true' />
            </Button>
          )}
          {hasActiveFilters && (
            <Button
              type='button'
              size='sm'
              variant='outline'
              onClick={onResetFilters}
            >
              重置筛选条件
            </Button>
          )}
        </div>
      }
      countLabel={`本页 ${items.length} 条 · Keyset 游标分页`}
      hasPrev={hasPrev}
      hasNext={hasNext}
      onPrev={onPrev}
      onNext={onNext}
    >
      <Table>
        <TableHeader>
          <TableRow>
            <TableHead>时间 / Request ID</TableHead>
            <TableHead>组织 / 渠道</TableHead>
            <TableHead>模型 / 操作</TableHead>
            <TableHead>HTTP / 延迟</TableHead>
            <TableHead className='text-right'>尝试 & 操作</TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {items.map((log) => {
            const isSelected = inspectingId === log.request_id
            const attemptMeta = attemptSummaryMeta(log)
            return (
              <TableRow
                key={log.request_id}
                data-state={isSelected ? 'selected' : undefined}
              >
                <TableCell>
                  <div className='space-y-0.5'>
                    <CopyableText
                      value={log.request_id}
                      className={cn(
                        'font-semibold',
                        isSelected
                          ? 'text-[var(--brand-on-soft)]'
                          : 'text-[var(--text-primary)]'
                      )}
                    />
                    <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                      {formatDateTime(log.started_at)}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className='space-y-0.5'>
                    <div className='text-[13px] font-medium text-[var(--text-primary)]'>
                      {log.organization_name ?? log.organization_id ?? '—'}
                    </div>
                    <div className='flex items-center gap-1.5 text-[12px] text-[var(--text-muted)]'>
                      {log.channel_name && (
                        <ProviderBadge provider={log.channel_name} />
                      )}
                      <span className='truncate'>
                        {log.channel_name ?? log.channel_id ?? '未路由'}
                      </span>
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className='space-y-0.5'>
                    <div className='font-mono-tabular flex items-center gap-1.5 text-[12.5px] font-medium text-[var(--text-primary)]'>
                      {log.model_public_id &&
                        log.model_public_id !== 'unknown' && (
                          <ProviderBadge provider={log.model_public_id} />
                        )}
                      <span>{log.model_public_id}</span>
                    </div>
                    <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                      {log.operation}
                    </div>
                  </div>
                </TableCell>
                <TableCell>
                  <div className='space-y-1'>
                    <div className='flex items-center gap-2 whitespace-nowrap'>
                      <span
                        className={cn(
                          'font-mono-tabular inline-flex items-center rounded-full border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
                          httpStatusChipClass(log.http_status)
                        )}
                      >
                        HTTP {log.http_status}
                      </span>
                      <span className='font-mono-tabular text-[12.5px] text-[var(--text-secondary)]'>
                        {log.duration_ms.toLocaleString()}ms
                      </span>
                    </div>
                    {(log.ttft_ms !== null || log.error_code) && (
                      <div className='font-mono-tabular flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]'>
                        {log.ttft_ms !== null && (
                          <span>TTFT {log.ttft_ms.toLocaleString()}ms</span>
                        )}
                        {log.error_code && (
                          <span className='rounded border border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] px-1.5 py-0.25 text-[11px] text-[var(--status-danger)]'>
                            {log.error_code}
                          </span>
                        )}
                      </div>
                    )}
                  </div>
                </TableCell>
                <TableCell className='w-px text-right whitespace-nowrap'>
                  <div className='inline-flex items-center justify-end gap-2.5'>
                    <span
                      className={cn(
                        'font-mono-tabular text-[12px] whitespace-nowrap',
                        attemptMeta.className
                      )}
                    >
                      {attemptMeta.label}
                    </span>
                    <Button
                      type='button'
                      size='sm'
                      variant={isSelected ? 'default' : 'outline'}
                      onClick={() => onInspect(log.request_id)}
                    >
                      <Eye className='size-3.5' /> 诊断详情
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
