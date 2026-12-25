import { type AdminMailJobRecord, type MailJobTemplate } from '@/api/ops'

export type MailJobBusinessCategory =
  | 'ACCOUNT_ACTIVATION'
  | 'PASSWORD_RESET'
  | 'ORG_INVITE'
  | 'EMAIL_VERIFY'
  | 'ALERT'

export type MailJobCategoryFilter = 'ALL' | MailJobBusinessCategory
export type MailJobStatusFilter = 'ALL' | AdminMailJobRecord['status']

export const MAIL_JOB_CATEGORY_LABELS: Record<MailJobBusinessCategory, string> =
  {
    ACCOUNT_ACTIVATION: '账号激活',
    PASSWORD_RESET: '密码重置',
    ORG_INVITE: '团队邀请',
    EMAIL_VERIFY: '邮箱验证',
    ALERT: '余额 / 消费告警',
  }

export const MAIL_JOB_CATEGORY_SUBTITLES: Record<
  MailJobBusinessCategory,
  string
> = {
  ACCOUNT_ACTIVATION: '客户首次激活邮件',
  PASSWORD_RESET: '安全密码重置邮件',
  ORG_INVITE: '组织成员邀请邮件',
  EMAIL_VERIFY: '邮箱地址验证邮件',
  ALERT: '余额与用量告警邮件',
}

export const MAIL_JOB_STATUS_LABELS: Record<
  AdminMailJobRecord['status'] | 'SENDING',
  string
> = {
  PENDING: '排队中',
  SENDING: '发送中',
  SENT: '已发送',
  FAILED: '发送失败',
}

export const MAIL_JOB_CATEGORY_ORDER: readonly MailJobBusinessCategory[] = [
  'ACCOUNT_ACTIVATION',
  'PASSWORD_RESET',
  'ORG_INVITE',
  'EMAIL_VERIFY',
  'ALERT',
]

export function resolveMailJobCategory(
  job: Pick<AdminMailJobRecord, 'template' | 'payload'> & {
    subject?: string
  }
): MailJobBusinessCategory {
  if (job.template === 'ACCOUNT_ACTIVATION') {
    return 'ACCOUNT_ACTIVATION'
  }
  if (job.template === 'EMAIL_VERIFY') {
    return 'EMAIL_VERIFY'
  }
  if (job.template === 'ORG_INVITE') {
    return 'ORG_INVITE'
  }
  if (job.template === 'PASSWORD_RESET') {
    if (job.payload.purpose === 'ACCOUNT_ACTIVATION') {
      return 'ACCOUNT_ACTIVATION'
    }
    const normalizedSubject = job.subject?.toLowerCase() ?? ''
    if (
      normalizedSubject.includes('activate') ||
      normalizedSubject.includes('激活')
    ) {
      return 'ACCOUNT_ACTIVATION'
    }
    return 'PASSWORD_RESET'
  }
  return job.payload.kind === 'EMAIL_VERIFY' ? 'EMAIL_VERIFY' : 'ALERT'
}

export function resolveMailJobTemplateQuery(
  category: MailJobCategoryFilter
): MailJobTemplate | undefined {
  switch (category) {
    case 'ACCOUNT_ACTIVATION':
      return 'ACCOUNT_ACTIVATION'
    case 'PASSWORD_RESET':
      return 'PASSWORD_RESET'
    case 'ORG_INVITE':
      return 'ORG_INVITE'
    case 'EMAIL_VERIFY':
      return 'EMAIL_VERIFY'
    case 'ALERT':
      return 'ALERT'
    default:
      return undefined
  }
}

export function filterMailJobs(
  items: readonly AdminMailJobRecord[],
  category: MailJobCategoryFilter,
  keyword: string
): AdminMailJobRecord[] {
  const normalizedKeyword = keyword.trim().toLowerCase()
  return items.filter((job) => {
    if (category !== 'ALL' && resolveMailJobCategory(job) !== category) {
      return false
    }
    if (!normalizedKeyword) {
      return true
    }
    return (
      job.recipient_email.toLowerCase().includes(normalizedKeyword) ||
      job.subject.toLowerCase().includes(normalizedKeyword) ||
      (job.last_error?.toLowerCase().includes(normalizedKeyword) ?? false)
    )
  })
}

export function formatMailJobError(error: string | null): string | null {
  if (!error) return null
  if (error === 'smtp_not_configured') {
    return '未配置或未启用 SMTP（smtp_not_configured）'
  }
  return error
}

export function categoryChipClass(category: MailJobBusinessCategory): string {
  switch (category) {
    case 'ACCOUNT_ACTIVATION':
      return 'border-[var(--brand-border)] bg-[var(--brand-soft)] text-[var(--brand-on-soft)]'
    case 'PASSWORD_RESET':
      return 'border-[var(--status-warning-border)] bg-[var(--status-warning-bg)] text-[var(--status-warning)]'
    case 'ORG_INVITE':
      return 'border-[var(--status-info-border)] bg-[var(--status-info-bg)] text-[var(--status-info)]'
    case 'EMAIL_VERIFY':
      return 'border-[var(--status-success-border)] bg-[var(--status-success-bg)] text-[var(--status-success)]'
    case 'ALERT':
      return 'border-[var(--status-danger-border)] bg-[var(--status-danger-bg)] text-[var(--status-danger)]'
  }
}
