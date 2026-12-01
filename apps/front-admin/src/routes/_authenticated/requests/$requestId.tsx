import { createFileRoute } from '@tanstack/react-router'
import { RequestPage } from '@/features/ledger/request-page'

export const Route = createFileRoute('/_authenticated/requests/$requestId')({
  component: RequestPage,
})
