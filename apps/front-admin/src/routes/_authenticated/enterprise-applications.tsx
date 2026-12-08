import { createFileRoute, redirect } from '@tanstack/react-router'

export const Route = createFileRoute('/_authenticated/enterprise-applications')(
  {
    validateSearch: (search: Record<string, unknown>) => search,
    beforeLoad: ({ search }) => {
      throw redirect({
        to: '/organizations',
        search: { ...search, tab: 'applications' } as never,
        replace: true,
      })
    },
  }
)
