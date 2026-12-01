import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { textFilter } from '@/lib/list-search'
import { OverviewPage } from '@/features/overview/overview-page'
import { summaryRanges } from '@/features/overview/summary'

export const Route = createFileRoute('/_authenticated/')({
  validateSearch: z.object({
    range: z.enum(summaryRanges).optional().catch(undefined),
    from: textFilter,
    to: textFilter,
    billing_account_id: textFilter,
    currency: textFilter,
  }),
  component: OverviewPage,
})
