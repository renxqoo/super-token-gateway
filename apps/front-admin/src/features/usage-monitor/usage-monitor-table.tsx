import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { Badge } from '@gateway/console-ui/ui/badge'
import { Button } from '@gateway/console-ui/ui/button'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@gateway/console-ui/ui/table'
import { Check, CheckCheck, Eye } from 'lucide-react'
import { type AdminUsageMonitorFinding } from '@/api/observability'
import { StatusBadge } from '@/components/display/status-badge'

type UsageMonitorTableProps = {
  items: readonly AdminUsageMonitorFinding[]
  selectedFindingId: string | null
  isUpdating: boolean
  onAcknowledge: (finding: AdminUsageMonitorFinding) => void
  onRequestResolve: (finding: AdminUsageMonitorFinding) => void
  onInspect: (finding: AdminUsageMonitorFinding) => void
}

export function UsageMonitorTable({
  items,
  selectedFindingId,
  isUpdating,
  onAcknowledge,
  onRequestResolve,
  onInspect,
}: UsageMonitorTableProps) {
  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead>发现时间</TableHead>
          <TableHead>规则 / 等级</TableHead>
          <TableHead>组织 / API Key</TableHead>
          <TableHead>状态</TableHead>
          <TableHead className='text-right'>处置</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {items.map((finding) => {
          const isSelected = selectedFindingId === finding.id
          return (
            <TableRow
              key={finding.id}
              data-state={isSelected ? 'selected' : undefined}
            >
              <TableCell>
                <div className='space-y-0.5'>
                  <div
                    className={cn(
                      'font-mono-tabular text-[12.5px] whitespace-nowrap',
                      isSelected
                        ? 'font-semibold text-[var(--brand-on-soft)]'
                        : 'font-medium text-[var(--text-primary)]'
                    )}
                  >
                    {formatDateTime(finding.created_at)}
                  </div>
                  <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                    {formatDateTime(finding.window_start)} →{' '}
                    {formatDateTime(finding.window_end)}
                  </div>
                </div>
              </TableCell>
              <TableCell>
                <div className='flex flex-wrap items-center gap-1.5'>
                  <StatusBadge
                    domain='usageMonitorSeverity'
                    value={finding.severity}
                    dot
                  />
                  <StatusBadge
                    domain='usageMonitorRule'
                    value={finding.rule_code}
                  />
                </div>
              </TableCell>
              <TableCell>
                <div className='space-y-0.5'>
                  <div className='flex flex-wrap items-center gap-1.5 text-[13px] font-medium text-[var(--text-primary)]'>
                    <span>
                      {finding.organization_name ?? finding.organization_id}
                    </span>
                    {finding.organization_is_internal && (
                      <Badge variant='secondary' className='text-[10.5px]'>
                        内部调试
                      </Badge>
                    )}
                  </div>
                  {finding.api_key_prefix && (
                    <div className='font-mono-tabular text-[12px] text-[var(--text-muted)]'>
                      {finding.api_key_name ?? ''} ({finding.api_key_prefix}…)
                    </div>
                  )}
                </div>
              </TableCell>
              <TableCell>
                <StatusBadge
                  domain='usageMonitorStatus'
                  value={finding.status}
                  dot
                />
              </TableCell>
              <TableCell className='w-px text-right whitespace-nowrap'>
                <div className='inline-flex items-center justify-end gap-1.5'>
                  {finding.status === 'OPEN' && (
                    <Button
                      type='button'
                      size='sm'
                      variant='outline'
                      disabled={isUpdating}
                      onClick={() => onAcknowledge(finding)}
                    >
                      <Check className='size-3.5' /> 确认
                    </Button>
                  )}
                  {finding.status !== 'RESOLVED' && (
                    <Button
                      type='button'
                      size='sm'
                      disabled={isUpdating}
                      onClick={() => onRequestResolve(finding)}
                    >
                      <CheckCheck className='size-3.5' /> 标为已解决
                    </Button>
                  )}
                  <Button
                    type='button'
                    size='sm'
                    variant='ghost'
                    className='text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                    onClick={() => onInspect(finding)}
                  >
                    <Eye className='size-3.5' /> 指标
                  </Button>
                </div>
              </TableCell>
            </TableRow>
          )
        })}
      </TableBody>
    </Table>
  )
}
