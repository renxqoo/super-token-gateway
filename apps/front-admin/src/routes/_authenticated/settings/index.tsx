import { z } from 'zod'
import { createFileRoute, redirect } from '@tanstack/react-router'

const settingsIndexSearchSchema = z.object({
  tab: z
    .enum(['general', 'risk', 'monitor', 'smtp', 'mail'])
    .optional()
    .catch(undefined),
})

const tabTargetRoute = {
  general: '/settings/general',
  risk: '/settings/risk',
  monitor: '/settings/monitor',
  smtp: '/settings/mail',
  mail: '/settings/mail',
} as const

export const Route = createFileRoute('/_authenticated/settings/')({
  validateSearch: settingsIndexSearchSchema,
  beforeLoad: ({ search }) => {
    const to = search.tab ? tabTargetRoute[search.tab] : '/settings/general'
    throw redirect({ to, replace: true })
  },
})
