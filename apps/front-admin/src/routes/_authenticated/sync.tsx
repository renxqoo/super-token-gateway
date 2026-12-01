import { createFileRoute } from '@tanstack/react-router'
import { SyncPage } from '@/features/monitoring/sync-page'

export const Route = createFileRoute('/_authenticated/sync')({
  component: SyncPage,
})
