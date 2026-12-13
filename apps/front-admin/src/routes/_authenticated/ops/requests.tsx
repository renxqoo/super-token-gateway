import { createFileRoute } from '@tanstack/react-router'
import { listSearch } from '@/lib/list-search'
import { OpsRequestsHubPage } from '@/features/monitoring/ops-requests-hub-page'

export const Route = createFileRoute('/_authenticated/ops/requests')({
  validateSearch: listSearch(
    'tab',
    'request_id',
    'user_id',
    'model',
    'channel',
    'channel_id',
    'failure_kind',
    'failed_channel_id',
    'outcome',
    'billing_account_id',
    'status',
    'refund_eligibility'
  ),
  component: OpsRequestsHubPage,
})
