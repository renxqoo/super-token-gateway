import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { EnterpriseOverrunsPage } from '@/features/enterprise/overruns-page'

export const Route = createFileRoute('/_authenticated/enterprise-overruns')({
  validateSearch: listSearch('billing_account_id'),
  component: EnterpriseOverrunsPage,
})
