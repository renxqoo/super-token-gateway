import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { AdminApiKeysPage } from '@/features/billing/api-keys-page'

export const Route = createFileRoute('/_authenticated/api-keys')({
  validateSearch: listSearch('search', 'billing_account_id', 'include_revoked'),
  component: AdminApiKeysPage,
})
