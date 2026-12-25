import { describe, expect, it } from 'vitest'
import {
  allocationStatusOf,
  computeAllocationProgress,
  hasOverspentSummaryTotal,
} from '../allocation-budget-math'

describe('allocation-budget-math', () => {
  it('classifies revoked, expired, and active allocation statuses deterministically', () => {
    const now = Date.parse('2026-12-24T12:00:00.000Z')
    expect(
      allocationStatusOf(
        {
          revoked_at: '2026-12-20T00:00:00.000Z',
          expires_at: '2027-01-01T00:00:00.000Z',
        },
        now
      )
    ).toBe('REVOKED')
    expect(
      allocationStatusOf(
        { revoked_at: null, expires_at: '2026-12-24T12:00:00.000Z' },
        now
      )
    ).toBe('EXPIRED')
    expect(
      allocationStatusOf(
        { revoked_at: null, expires_at: '2026-12-25T00:00:00.000Z' },
        now
      )
    ).toBe('ACTIVE')
    expect(
      allocationStatusOf({ revoked_at: null, expires_at: null }, now)
    ).toBe('ACTIVE')
  })

  it('computes BigInt progress, overspent derivation, and clamped bar width accurately', () => {
    const normal = computeAllocationProgress({
      allocated_atoms: '100000000000',
      spent_atoms: '25000000000',
    })
    expect(normal).toEqual({
      spentBig: 25_000_000_000n,
      allocBig: 100_000_000_000n,
      overspentBig: 0n,
      isOverspent: false,
      rawPct: 25,
      barWidth: 25,
    })

    const derivedOverspent = computeAllocationProgress({
      allocated_atoms: '100000000000',
      spent_atoms: '125500000000',
    })
    expect(derivedOverspent).toEqual({
      spentBig: 125_500_000_000n,
      allocBig: 100_000_000_000n,
      overspentBig: 25_500_000_000n,
      isOverspent: true,
      rawPct: 125.5,
      barWidth: 100,
    })

    const explicitOverspent = computeAllocationProgress({
      allocated_atoms: '100000000000',
      spent_atoms: '100000000000',
      overspent_atoms: '5000000000',
    })
    expect(explicitOverspent.isOverspent).toBe(true)
    expect(explicitOverspent.overspentBig).toBe(5_000_000_000n)
  })

  it('detects positive overspent summary totals only when flag and amount are positive', () => {
    expect(
      hasOverspentSummaryTotal({
        has_overspent_member: true,
        total_allocation_overspent_atoms: '1',
      })
    ).toBe(true)
    expect(
      hasOverspentSummaryTotal({
        has_overspent_member: true,
        total_allocation_overspent_atoms: '0',
      })
    ).toBe(false)
    expect(
      hasOverspentSummaryTotal({
        has_overspent_member: false,
        total_allocation_overspent_atoms: '100',
      })
    ).toBe(false)
  })
})
