import { CopyableText } from '@gateway/console-ui/display/copyable-text'
import { DetailSheet } from '@gateway/console-ui/display/detail-sheet'
import { JsonView } from '@gateway/console-ui/display/json-view'
import { formatDateTime } from '@gateway/console-ui/lib/datetime'
import { cn } from '@gateway/console-ui/lib/utils'
import { Button } from '@gateway/console-ui/ui/button'
import { RotateCcw } from 'lucide-react'
import { type AdminMailJobRecord } from '@/api/ops'
import {
  categoryChipClass,
  formatMailJobError,
  MAIL_JOB_CATEGORY_LABELS,
  MAIL_JOB_CATEGORY_SUBTITLES,
  MAIL_JOB_STATUS_LABELS,
  resolveMailJobCategory,
} from './mail-job-helpers'

export function MailJobStatusPill({
  status,
}: {
  status: AdminMailJobRecord['status']
}) {
  const styleClass =
    status === 'SENT'
      ? 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
      : status === 'FAILED'
        ? 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
        : 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
  const dotClass =
    status === 'SENT'
      ? 'bg-[var(--status-success)]'
      : status === 'FAILED'
        ? 'bg-[var(--status-danger)]'
        : 'bg-[var(--status-warning)]'

  return (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        styleClass
      )}
    >
      <span
        aria-hidden='true'
        className={cn('size-1.5 shrink-0 rounded-full', dotClass)}
      />
      {MAIL_JOB_STATUS_LABELS[status]}
    </span>
  )
}

export function MailJobDetailSheet({
  job,
  isRetrying,
  retryingJobId,
  onClose,
  onRetry,
}: {
  job: AdminMailJobRecord | null
  isRetrying: boolean
  retryingJobId: string | null
  onClose: () => void
  onRetry: (jobId: string) => void
}) {
  return (
    <DetailSheet
      open={Boolean(job)}
      onClose={onClose}
      size='md'
      title='邮件投递详情'
      copyableId={job?.id}
      badge={job ? <MailJobStatusPill status={job.status} /> : undefined}
      description={job?.recipient_email ?? ''}
      footer={
        job?.status === 'FAILED' ? (
          <Button
            type='button'
            disabled={isRetrying && retryingJobId === job.id}
            onClick={() => onRetry(job.id)}
          >
            <RotateCcw className='size-3.5' /> 重新加入待投递队列
          </Button>
        ) : undefined
      }
    >
      {job && (
        <div className='space-y-5'>
          <section className='token-well divide-y divide-[var(--border-subtle)] overflow-hidden text-[12.5px]'>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>任务 ID</span>
              <CopyableText
                value={job.id}
                className='max-w-none font-medium text-[var(--text-primary)]'
              />
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                业务类型 / 用途
              </span>
              <div className='flex items-center gap-2'>
                <span
                  className={cn(
                    'inline-flex items-center rounded-md border px-2 py-0.5 text-[11.5px] font-semibold',
                    categoryChipClass(resolveMailJobCategory(job))
                  )}
                >
                  {MAIL_JOB_CATEGORY_LABELS[resolveMailJobCategory(job)]}
                </span>
                <span className='text-[12px] text-[var(--text-secondary)]'>
                  {MAIL_JOB_CATEGORY_SUBTITLES[resolveMailJobCategory(job)]}
                </span>
              </div>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>收件人</span>
              <CopyableText
                value={job.recipient_email}
                className='max-w-none font-medium text-[var(--text-primary)]'
              />
            </div>
            <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>主题</span>
              <span className='text-right font-medium text-[var(--text-primary)]'>
                {job.subject}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                投递状态 / 重试
              </span>
              <div className='flex items-center gap-2'>
                <MailJobStatusPill status={job.status} />
                <span className='font-mono-tabular text-[12px] text-[var(--text-secondary)]'>
                  尝试 {job.attempts} 次
                </span>
              </div>
            </div>
            {job.last_error && (
              <div className='flex items-start justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  最后错误
                </span>
                <span className='font-mono-tabular text-right text-[12px] font-medium text-[var(--status-danger)]'>
                  {formatMailJobError(job.last_error)}
                </span>
              </div>
            )}
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                创建时间
              </span>
              <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                {formatDateTime(job.created_at, true)}
              </span>
            </div>
            <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
              <span className='shrink-0 text-[var(--text-muted)]'>
                下次重试时间
              </span>
              <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                {formatDateTime(job.next_attempt_at, true)}
              </span>
            </div>
            {job.sent_at && (
              <div className='flex items-center justify-between gap-4 px-4 py-2.5'>
                <span className='shrink-0 text-[var(--text-muted)]'>
                  发送成功时间
                </span>
                <span className='font-mono-tabular text-[12px] font-medium text-[var(--text-primary)]'>
                  {formatDateTime(job.sent_at, true)}
                </span>
              </div>
            )}
          </section>
          <section className='space-y-2'>
            <h3 className='text-[13px] font-semibold text-[var(--text-primary)]'>
              脱敏载荷（敏感 Token 已脱敏）
            </h3>
            <JsonView title='mail_payload' value={job.payload} />
          </section>
        </div>
      )}
    </DetailSheet>
  )
}
