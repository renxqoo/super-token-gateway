import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { ModelsPage } from '@/features/models/models-page'

const modelsSearchSchema = z.object({
  tab: z.string().optional(),
  q: z.string().optional(),
})

export const Route = createFileRoute('/_authenticated/models')({
  validateSearch: (search) => modelsSearchSchema.parse(search),
  component: ModelsPage,
})
