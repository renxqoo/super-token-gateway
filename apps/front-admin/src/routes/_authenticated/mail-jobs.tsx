import { createFileRoute } from '@tanstack/react-router'
import { MailJobsPage } from '@/features/mail-jobs/mail-jobs-page'

export const Route = createFileRoute('/_authenticated/mail-jobs')({
  component: MailJobsPage,
})
