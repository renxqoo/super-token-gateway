import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute(
  '/_authenticated/(legacy)/pricing-templates'
)({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/pricing/templates',
      search: search as never,
      replace: true,
    })
  },
})
