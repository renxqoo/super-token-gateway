import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { textFilter } from '@/lib/list-search'
import { RouteReleasesPage } from '@/features/releases/route-releases-page'

export const Route = createFileRoute('/_authenticated/route-releases')({
  validateSearch: z.object({ model: textFilter, release: textFilter }),
  component: RouteReleasesPage,
})
