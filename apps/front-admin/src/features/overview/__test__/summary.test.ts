import { describe, expect, it } from 'vitest'
import { type SummaryDimension } from '@/api/finance'
import { activeRange, rankByRevenue, toSummaryQuery } from '../summary'

const now = new Date('2026-03-08T12:00:00.000Z')

function dimension(key: string, currency: string, revenue: string) {
  return {
    key,
    currency,
    net_customer_revenue_atoms: revenue,
  } as SummaryDimension
}

describe('summary filters', () => {
  it.each([
    [undefined, '2026-03-01T12:00:00.000Z'],
    ['24h' as const, '2026-03-07T12:00:00.000Z'],
    ['30d' as const, '2026-02-06T12:00:00.000Z'],
  ])('resolves the range %s to its start time', (range, from) => {
    expect(toSummaryQuery({ range }, now).from).toBe(from)
  })

  it('sends no start time for the full history', () => {
    expect(toSummaryQuery({ range: 'all', currency: 'USD' }, now)).toEqual({
      billing_account_id: undefined,
      currency: 'USD',
    })
  })

  it('uses custom dates instead of the preset range', () => {
    const filters = { range: '24h' as const, to: '2026-01-01T00:00:00.000Z' }

    expect(activeRange(filters)).toBeUndefined()
    expect(toSummaryQuery(filters, now)).toMatchObject({
      from: undefined,
      to: '2026-01-01T00:00:00.000Z',
    })
  })
})

describe('rankByRevenue', () => {
  it('ranks one currency exactly and leaves out the others', () => {
    const rows = [
      dimension('small', 'USD', '9007199254740992'),
      dimension('other', 'CNY', '99999999999999999999'),
      dimension('refund', 'USD', '-5'),
      dimension('large', 'USD', '9007199254740993'),
    ]

    expect(rankByRevenue(rows, 'USD').map(({ key }) => key)).toEqual([
      'large',
      'small',
      'refund',
    ])
  })
})
