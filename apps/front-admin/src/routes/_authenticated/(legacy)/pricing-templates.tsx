import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute(
  '/_authenticated/(legacy)/pricing-templates'
)({
  validateSearch: (search: Record<string, unknown>) => search,
  beforeLoad: ({ search }) => {
    throw redirect({
      to: '/pricing/rules',
      search: { ...search, tab: 'templates' } as never,
      replace: true,
    })
  },
})
