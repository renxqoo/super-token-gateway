import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { RequestLogsPage } from '@/features/monitoring/request-logs-page'

export const Route = createFileRoute('/_authenticated/request-logs')({
  validateSearch: listSearch(
    'request_id',
    'model',
    'channel',
    'channel_id',
    'failure_kind',
    'failed_channel_id',
    'outcome'
  ),
  component: RequestLogsPage,
})
