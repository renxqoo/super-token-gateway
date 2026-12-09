import { expect, it } from 'vitest'
import { rateVersionStates } from '../rate-versions'

const versions = [
  {
    id: 'old',
    base_currency: 'USD',
    quote_currency: 'CNY',
    effective_from: '2026-12-01T00:00:00Z',
    effective_to: '2026-12-04T00:00:00Z',
  },
  {
    id: 'new',
    base_currency: 'USD',
    quote_currency: 'CNY',
    effective_from: '2026-12-02T00:00:00Z',
    effective_to: '2026-12-03T00:00:00Z',
  },
  {
    id: 'cancelled',
    base_currency: 'USD',
    quote_currency: 'CNY',
    effective_from: '2026-12-03T00:00:00Z',
    effective_to: null,
    cancelled_at: '2026-12-01T00:00:00Z',
  },
  {
    id: 'other-pair',
    base_currency: 'USD',
    quote_currency: 'EUR',
    effective_from: '2026-12-01T00:00:00Z',
    effective_to: null,
  },
  {
    id: 'point-anchor',
    base_currency: 'USD',
    effective_from: '2026-12-01T00:00:00Z',
    effective_to: null,
  },
]

it.each([
  ['2026-12-01T23:59:59.999Z', 'ACTIVE', 'SCHEDULED'],
  ['2026-12-02T00:00:00Z', 'SUPERSEDED', 'ACTIVE'],
  ['2026-12-02T23:59:59.999Z', 'SUPERSEDED', 'ACTIVE'],
  ['2026-12-03T00:00:00Z', 'ACTIVE', 'EXPIRED'],
  ['2026-12-04T00:00:00Z', 'EXPIRED', 'EXPIRED'],
])(
  'keeps exchange pairs and point anchors independent at %s regardless of row order',
  (time, oldState, newState) => {
    for (const rows of [
      versions,
      [...versions].reverse(),
      [...versions.slice(2), ...versions.slice(0, 2)],
    ]) {
      expect(
        Object.fromEntries(rateVersionStates(rows, Date.parse(time)))
      ).toEqual({
        old: oldState,
        new: newState,
        cancelled: 'CANCELLED',
        'other-pair': 'ACTIVE',
        'point-anchor': 'ACTIVE',
      })
    }
  }
)
