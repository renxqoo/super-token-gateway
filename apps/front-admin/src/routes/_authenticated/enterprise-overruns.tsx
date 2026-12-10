import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/enterprise-overruns')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/finance/reconciliation',
      search: { ...search, tab: 'overruns' } as never,
      replace: true,
    })
  },
})
