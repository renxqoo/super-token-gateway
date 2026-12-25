import { createFileRoute } from '@tanstack/react-router'
import { AsyncTasksPage } from '@/features/async-tasks/async-tasks-page'

export const Route = createFileRoute('/_authenticated/async-tasks')({
  component: AsyncTasksPage,
})
