import { type AdminMailJobRecord } from '@/api/ops'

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

export const MAIL_JOB_STATUS_LABELS: Record<
  AdminMailJobRecord['status'],
  string
> = {
  PENDING: '待投递',
  SENT: '已发送',
  FAILED: '投递失败',
}

export const MAIL_JOB_CATEGORY_ORDER: readonly MailJobBusinessCategory[] = [
  'ACCOUNT_ACTIVATION',
  'PASSWORD_RESET',
  'ORG_INVITE',
  'EMAIL_VERIFY',
  'ALERT',
]

export function resolveMailJobCategory(
  job: Pick<AdminMailJobRecord, 'template' | 'payload'>
): MailJobBusinessCategory {
  if (job.template === 'PASSWORD_RESET') {
    return job.payload.purpose === 'ACCOUNT_ACTIVATION'
      ? 'ACCOUNT_ACTIVATION'
      : 'PASSWORD_RESET'
  }
  if (job.template === 'ORG_INVITE') {
    return 'ORG_INVITE'
  }
  return job.payload.kind === 'EMAIL_VERIFY' ? 'EMAIL_VERIFY' : 'ALERT'
}

export function resolveMailJobTemplateQuery(
  category: MailJobCategoryFilter
): AdminMailJobRecord['template'] | undefined {
  switch (category) {
    case 'ACCOUNT_ACTIVATION':
    case 'PASSWORD_RESET':
      return 'PASSWORD_RESET'
    case 'ORG_INVITE':
      return 'ORG_INVITE'
    case 'EMAIL_VERIFY':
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
