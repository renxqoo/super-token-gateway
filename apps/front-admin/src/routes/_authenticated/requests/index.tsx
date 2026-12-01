import { createFileRoute } from '@tanstack/react-router'
import { RequestsPage } from '@/features/ledger/requests-page'

export const Route = createFileRoute('/_authenticated/requests/')({
  component: RequestsPage,
})
