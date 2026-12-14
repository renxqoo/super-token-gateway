import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { playgroundOperations } from '@gateway/ai/values'
import { PlaygroundPage } from '@/features/playground/playground-page'

export const Route = createFileRoute('/_authenticated/playground')({
  validateSearch: z.object({
    model: z.string().optional().catch(undefined),
    operation: z.enum(playgroundOperations).optional().catch(undefined),
  }),
  component: function PlaygroundRoute() {
    const { model, operation } = Route.useSearch()
    return <PlaygroundPage initialModel={model} initialOperation={operation} />
  },
})
