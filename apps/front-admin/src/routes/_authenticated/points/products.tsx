import { z } from 'zod'
import { createFileRoute } from '@tanstack/react-router'
import { PointProductsPage } from '@/features/points/point-products-page'

export const Route = createFileRoute('/_authenticated/points/products')({
  validateSearch: z.object({
    tab: z.literal('anchors').optional().catch(undefined),
  }),
  component: PointProductsPage,
})
