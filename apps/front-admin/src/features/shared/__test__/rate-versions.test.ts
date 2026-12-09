import { compileRatingPlan, findActiveFx } from '@gateway/kernel'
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

it('property: rateVersionStates has at most one ACTIVE per pair and agrees with kernel findActiveFx across permutations and timestamps', () => {
  let seed = 20261209
  const nextInt = (max: number) => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0
    return seed % max
  }
  const pairs: readonly [string, string][] = [
    ['USD', 'CNY'],
    ['USD', 'EUR'],
    ['EUR', 'CNY'],
  ]
  const baseMs = Date.UTC(2026, 0, 1, 0, 0, 0)
  for (let trial = 0; trial < 40; trial++) {
    const rows: {
      id: string
      base_currency: string
      quote_currency: string
      effective_from: string
      effective_to: string | null
      cancelled_at?: string
    }[] = []
    let seq = 0
    for (const [base, quote] of pairs) {
      const usedStarts = new Set<number>()
      const count = 1 + nextInt(4)
      for (let i = 0; i < count; i++) {
        let startDay = nextInt(20)
        while (usedStarts.has(startDay)) startDay = (startDay + 1) % 30
        usedStarts.add(startDay)
        const hasEnd = nextInt(2) === 1
        const endDay = hasEnd ? startDay + 1 + nextInt(10) : null
        const cancelled = nextInt(4) === 0
        rows.push({
          id: `fx-${trial}-${seq++}`,
          base_currency: base,
          quote_currency: quote,
          effective_from: new Date(
            baseMs + startDay * 86_400_000
          ).toISOString(),
          effective_to:
            endDay === null
              ? null
              : new Date(baseMs + endDay * 86_400_000).toISOString(),
          ...(cancelled
            ? { cancelled_at: new Date(baseMs - 86_400_000).toISOString() }
            : {}),
        })
      }
    }

    const plan = compileRatingPlan({
      rateCards: [],
      fxRates: rows
        .filter((r) => !r.cancelled_at)
        .map((r) => ({
          id: r.id,
          base_currency: r.base_currency,
          quote_currency: r.quote_currency,
          rate: { numerator: '7', denominator: '1' },
          effective_from: r.effective_from,
          ...(r.effective_to ? { effective_to: r.effective_to } : {}),
        })),
    })

    const reversed = [...rows].reverse()
    const rotated = [...rows.slice(2), ...rows.slice(0, 2)]
    for (const dayOffset of [0, 3, 7, 12, 18, 25, 35]) {
      const nowMs = baseMs + dayOffset * 86_400_000
      const canonical = rateVersionStates(rows, nowMs)
      expect(Object.fromEntries(rateVersionStates(reversed, nowMs))).toEqual(
        Object.fromEntries(canonical)
      )
      expect(Object.fromEntries(rateVersionStates(rotated, nowMs))).toEqual(
        Object.fromEntries(canonical)
      )
      for (const [base, quote] of pairs) {
        const activeIds = rows
          .filter(
            (r) =>
              r.base_currency === base &&
              r.quote_currency === quote &&
              canonical.get(r.id) === 'ACTIVE'
          )
          .map((r) => r.id)
        expect(activeIds.length).toBeLessThanOrEqual(1)
        const kernelActive = findActiveFx(plan, base, quote, nowMs)
        expect(activeIds[0] ?? null).toBe(kernelActive?.raw.id ?? null)
      }
    }
  }
})
