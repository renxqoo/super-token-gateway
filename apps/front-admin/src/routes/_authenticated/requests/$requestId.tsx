import { createFileRoute } from '@tanstack/react-router'
import { RequestPage } from '@/features/ledger/request-page'

type RequestOrigin = 'reconciliation' | 'flows' | 'ledger' | 'ops'
const validSources = new Set<string>([
  'reconciliation',
  'flows',
  'ledger',
  'ops',
])

export const Route = createFileRoute('/_authenticated/requests/$requestId')({
  validateSearch: (raw: Record<string, unknown>): { from?: RequestOrigin } =>
    typeof raw.from === 'string' && validSources.has(raw.from)
      ? { from: raw.from as RequestOrigin }
      : {},
  component: RequestPage,
})
