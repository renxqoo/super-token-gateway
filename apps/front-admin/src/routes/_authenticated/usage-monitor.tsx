import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/usage-monitor')({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/ops/health',
      search: { ...search, tab: 'usage-monitor' } as never,
      replace: true,
    })
  },
})
