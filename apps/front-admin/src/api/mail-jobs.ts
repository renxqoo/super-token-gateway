import { http } from './client'
import { segment, type JsonObject } from './shared'

export type MailJobTemplate =
  | 'ORG_INVITE'
  | 'ALERT'
  | 'PASSWORD_RESET'
  | 'EMAIL_VERIFY'
  | 'ACCOUNT_ACTIVATION'

export type AdminMailJobRecord = {
  id: string
  recipient_email: string
  template: MailJobTemplate
  subject: string
  payload: JsonObject
  status: 'PENDING' | 'SENT' | 'FAILED'
  attempts: number
  next_attempt_at: string
  last_error: string | null
  created_at: string
  sent_at: string | null
}

export const mailJobsApi = {
  listMailJobs: (query?: {
    status?: 'PENDING' | 'SENT' | 'FAILED'
    template?: MailJobTemplate
    limit?: number
  }) => http.get<{ items: AdminMailJobRecord[] }>('/mail-jobs', query),
  retryMailJob: (jobId: string) =>
    http.post<{ mail_job: AdminMailJobRecord }>(
      `/mail-jobs/${segment(jobId)}/retry`,
      {}
    ),
}
