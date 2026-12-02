import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { PlaygroundPage } from '@/features/playground/playground-page'

export const Route = createFileRoute('/_authenticated/playground')({
  validateSearch: z.object({
    model: z.string().optional().catch(undefined),
  }),
  component: function PlaygroundRoute() {
    const { model } = Route.useSearch()
    return <PlaygroundPage initialModel={model} />
  },
})
