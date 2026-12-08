import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/credit-policy')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/reconciliation',
      search: { ...search, tab: 'credit-policy' } as never,
      replace: true,
    })
  },
})
