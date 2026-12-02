import { type SummaryDimension } from '@/api/finance'
import { compareAtoms } from '@/lib/money'

const rangeHours = { '24h': 24, '7d': 7 * 24, '30d': 30 * 24 }

export const summaryRanges = ['24h', '7d', '30d', 'all'] as const

export type SummaryRange = (typeof summaryRanges)[number]

export type SummaryFilters = {
  range?: SummaryRange
  from?: string
  to?: string
  billing_account_id?: string
  currency?: string
}

export function activeRange({ range, from, to }: SummaryFilters) {
  return from || to ? undefined : (range ?? '7d')
}

export function toSummaryQuery(filters: SummaryFilters, now: Date) {
  const { billing_account_id, from, to } = filters
  const currency = filters.currency?.trim().toUpperCase() || undefined
  const range = activeRange(filters)
  if (range === undefined) return { billing_account_id, currency, from, to }
  if (range === 'all') return { billing_account_id, currency }
  const start = new Date(now.getTime() - rangeHours[range] * 3_600_000)
  return { billing_account_id, currency, from: start.toISOString() }
}

export function rankByRevenue(rows: SummaryDimension[], currency: string) {
  return rows
    .filter((row) => row.currency === currency)
    .sort((left, right) =>
      compareAtoms(
        right.net_customer_revenue_atoms,
        left.net_customer_revenue_atoms
      )
    )
}
