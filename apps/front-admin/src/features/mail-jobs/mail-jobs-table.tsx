import { Link } from '@tanstack/react-router'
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
import { AlertTriangle, Eye, RotateCcw } from 'lucide-react'
import { type AdminMailJobRecord } from '@/api/ops'
import { MailJobStatusPill } from './mail-job-detail-sheet'
import {
  categoryChipClass,
  formatMailJobError,
  MAIL_JOB_CATEGORY_LABELS,
  MAIL_JOB_CATEGORY_SUBTITLES,
  resolveMailJobCategory,
} from './mail-job-helpers'

export function MailJobsTable({
  items,
  inspectingId,
  isRetrying,
  retryingJobId,
  onInspect,
  onRetry,
}: {
  items: readonly AdminMailJobRecord[]
  inspectingId: string | null
  isRetrying: boolean
  retryingJobId: string | null
  onInspect: (job: AdminMailJobRecord) => void
  onRetry: (jobId: string) => void
}) {
  const hasUnconfiguredSmtpError = items.some(
    (job) => job.last_error === 'smtp_not_configured'
  )

  return (
    <div className='space-y-4'>
      {hasUnconfiguredSmtpError && (
        <div className='flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] px-4 py-3 text-[13px] text-[var(--status-warning)]'>
          <div className='flex items-center gap-2.5'>
            <AlertTriangle aria-hidden='true' className='size-4 shrink-0' />
            <span className='font-medium'>
              存在因未启用或未配置 SMTP 导致的投递失败记录。请先完成 SMTP
              配置后再点击重试。
            </span>
          </div>
          <Button
            asChild
            size='sm'
            variant='outline'
            className='border-[var(--status-warning-border)] bg-[var(--bg-surface)] text-[var(--text-primary)]'
          >
            <Link to='/settings/mail'>前往配置 SMTP</Link>
          </Button>
        </div>
      )}

      <DataTableCard
        isEmpty={items.length === 0}
        emptyTitle='暂无匹配的邮件投递记录。'
        emptyDescription='可清空关键词或切换投递状态与业务类型查看全部记录。'
        countLabel={`共 ${items.length} 条邮件投递记录`}
      >
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>业务类型 / 收件人</TableHead>
              <TableHead>邮件主题</TableHead>
              <TableHead>状态 / 重试</TableHead>
              <TableHead>错误 / 时间</TableHead>
              <TableHead className='text-right'>操作</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((job) => {
              const category = resolveMailJobCategory(job)
              const formattedError = formatMailJobError(job.last_error)
              const isSelected = inspectingId === job.id
              const isFailed = job.status === 'FAILED'
              return (
                <TableRow
                  key={job.id}
                  data-state={isSelected ? 'selected' : undefined}
                  className={cn(
                    isFailed &&
                      !isSelected &&
                      'shadow-[inset_3px_0_0_var(--status-danger)]'
                  )}
                >
                  <TableCell>
                    <div className='space-y-1'>
                      <span
                        className={cn(
                          'inline-flex items-center rounded-md border px-2 py-0.5 text-[11px] font-semibold whitespace-nowrap',
                          categoryChipClass(category)
                        )}
                      >
                        {MAIL_JOB_CATEGORY_LABELS[category]}
                      </span>
                      <div className='font-mono-tabular text-[12.5px] font-medium text-[var(--text-primary)]'>
                        {job.recipient_email}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className='max-w-xs'>
                    <div
                      title={job.subject}
                      className='truncate text-[13px] font-medium text-[var(--text-primary)]'
                    >
                      {job.subject}
                    </div>
                    <div className='mt-0.5 text-[11.5px] text-[var(--text-muted)]'>
                      {MAIL_JOB_CATEGORY_SUBTITLES[category]}
                    </div>
                  </TableCell>
                  <TableCell>
                    <div className='space-y-1'>
                      <MailJobStatusPill status={job.status} />
                      <div className='font-mono-tabular text-[11.5px] text-[var(--text-muted)]'>
                        尝试 {job.attempts} 次
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className='max-w-xs'>
                    <div className='space-y-0.5'>
                      {formattedError && (
                        <div
                          className='font-mono-tabular truncate text-[12px] font-medium text-[var(--status-danger)]'
                          title={formattedError}
                        >
                          {formattedError}
                        </div>
                      )}
                      <div className='font-mono-tabular text-[11.5px] whitespace-nowrap text-[var(--text-muted)]'>
                        {formatDateTime(job.sent_at ?? job.created_at)}
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className='w-px text-right whitespace-nowrap'>
                    <div className='inline-flex items-center justify-end gap-1.5'>
                      {isFailed && (
                        <Button
                          type='button'
                          size='sm'
                          variant='outline'
                          className='border-[var(--brand-border)] text-[var(--brand-text)] hover:bg-[var(--brand-soft)]'
                          disabled={isRetrying && retryingJobId === job.id}
                          onClick={() => onRetry(job.id)}
                        >
                          <RotateCcw className='size-3.5' /> 重试
                        </Button>
                      )}
                      <Button
                        type='button'
                        size='sm'
                        variant='outline'
                        onClick={() => onInspect(job)}
                      >
                        <Eye className='size-3.5' /> 详情
                      </Button>
                    </div>
                  </TableCell>
                </TableRow>
              )
            })}
          </TableBody>
        </Table>
      </DataTableCard>
    </div>
  )
}
