import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/transactions')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/flows',
      search: { ...search, tab: 'transactions' } as never,
      replace: true,
    })
  },
})
