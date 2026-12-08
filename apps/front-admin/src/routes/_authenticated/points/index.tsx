import { createFileRoute, redirect } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'

export const Route = createFileRoute('/_authenticated/points/')({
  validateSearch: listSearch('state', 'billing_account_id'),
  beforeLoad: ({ search }) => {
    throw redirect({ to: '/points/orders', search, replace: true })
  },
})
