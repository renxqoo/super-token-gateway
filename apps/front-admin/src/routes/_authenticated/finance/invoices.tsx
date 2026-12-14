import { createFileRoute } from '@tanstack/react-router'
import { AdminInvoicesPage } from '@/features/billing/invoices-page'

export const Route = createFileRoute('/_authenticated/finance/invoices')({
  component: AdminInvoicesPage,
})
