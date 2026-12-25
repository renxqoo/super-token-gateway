import { createFileRoute } from '@tanstack/react-router'
import { AdminPlaygroundPage } from '@/features/playground/playground-page'

export const Route = createFileRoute('/_authenticated/playground')({
  component: AdminPlaygroundPage,
})
